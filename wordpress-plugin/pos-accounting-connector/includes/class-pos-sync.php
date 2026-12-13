<?php
/**
 * Two-way sync.
 *
 * **WordPress -> POS.** WooCommerce hooks observe what happens in the store and
 * enqueue it. Nothing is sent from inside a hook — see class-pos-queue.php for
 * why putting an HTTP call in the checkout request is not an option.
 *
 * **POS -> WordPress.** The cron run leases jobs from the app and applies them
 * to WooCommerce: stock levels, prices, whole-product updates, order statuses
 * and refunds; plus requests for a full catalogue, customer or order export.
 * Every job is acked, so the app knows what landed and what to retry.
 *
 * The payloads are deliberately WooCommerce's own REST shapes (`id`,
 * `line_items`, `regular_price`, `billing`). The app already knows how to read
 * those — it has been ingesting them from webhooks since the REST integration
 * shipped — so both connection modes feed one ingest path, and a store can
 * migrate from one mode to the other without a single order changing shape.
 *
 * ## The order-line fix (1.1.0)
 *
 * An order line used to carry `product_id` only. That looked harmless and was
 * not: for a variable product, `WC_Order_Item_Product::get_product()` returns
 * the *variation*, so this plugin sent the variation's id in `product_id` —
 * while a WooCommerce webhook sends the parent's id there and the variation's
 * id in `variation_id`. The same order, in the same app, resolved to two
 * different products depending on how the store was connected.
 *
 * Both ids are now sent, with WooCommerce's own names, and the app resolves
 * `variation_id` first. One shape, one answer, both doors.
 */

defined( 'ABSPATH' ) || exit;

class POS_Connector_Sync {

	/** Guards against a hook firing twice in one request for the same object. */
	private static $seen = array();

	/** How many orders one sweep may re-send, so a cron run finishes inside PHP's limit. */
	const ORDER_SWEEP_LIMIT = 200;

	/**
	 * How many persisted customer exports are open right now (#1206 PERF-06).
	 *
	 * Bootstrapping used to scan `wp_options` for `pos_connector_customer_export_%`
	 * on *every* request — a LIKE scan per storefront page view to find a row that
	 * exists for a few minutes a day. This counter, autoloaded with the rest of the
	 * options, is the only thing that lets the bootstrap run that scan.
	 */
	const CUSTOMER_EXPORT_OPEN_OPTION = 'pos_connector_customer_export_open_count';

	/** When the cron-side safety recheck last listed open exports. */
	const CUSTOMER_EXPORT_RECHECK_OPTION = 'pos_connector_customer_export_rechecked_at';

	/** How often, at most, a cron/admin request may re-scan for lost exports. */
	const CUSTOMER_EXPORT_RECHECK_SECONDS = 300;

	/**
	 * How many variations one parent save may fan out inside the request
	 * (#1206 PERF-02).
	 *
	 * Saving a variable product rewrites every child and WooCommerce fires no
	 * hook for the ones it changed, so the plugin walks the family itself. It
	 * used to do that with `limit => -1` on the admin/checkout request thread:
	 * a 1,000-variation family meant 1,000 product hydrations and 1,000 payload
	 * builds before the save returned. Now the first page goes out inline and
	 * the rest follows in bounded slices on cron, which is where the push
	 * happens anyway.
	 */
	const VARIATION_FANOUT_PAGE = 100;

	/** Seconds before the next fan-out slice runs. */
	const VARIATION_FANOUT_DELAY = 5;

	/** Cron event that finishes a variation fan-out past the inline page. */
	const VARIATION_FANOUT_HOOK = 'pos_connector_variation_fanout_continue';

	/**
	 * The media snapshot, in bounded slices (#1206 PERF-05).
	 *
	 * The verified media generation (#941) used to be walked end to end inside
	 * one content sweep — up to 500k attachments, each with its own `GET_LOCK(5)`
	 * and transaction, minutes of lock amplification on the same single PHP
	 * worker that owes checkout its 60-second fast lane. One invocation now
	 * reads for a bounded time, persists where it stopped and schedules the
	 * next slice.
	 */
	const MEDIA_SNAPSHOT_PAGE = 100;
	const MEDIA_SNAPSHOT_BUDGET_SECONDS = 20;
	const MEDIA_SNAPSHOT_DELAY = 5;
	const MEDIA_SNAPSHOT_HOOK = 'pos_connector_media_snapshot_continue';

	/** Cursor kind — one non-autoloaded option while a generation is open. */
	const MEDIA_SNAPSHOT_KIND = 'media_snapshot';

	/** A generation larger than this is not a snapshot; #941 caps it on both sides. */
	const MEDIA_SNAPSHOT_MAX_ROWS = 500000;

	/** Slices that may fail before the generation is abandoned. */
	const MEDIA_SNAPSHOT_MAX_FAILURES = 3;

	/**
	 * Most rows one push may carry. The app's own cap is 100 events per request.
	 */
	const PUSH_BATCH_ROWS = 100;

	/**
	 * Most payload bytes one push may carry, comfortably under the app's 2 MB
	 * body limit — the envelope and JSON's own escaping sit on top of what is
	 * measured here.
	 */
	const PUSH_BATCH_BYTES = 1200000;

	/**
	 * Issue #939 TAX-15 — most terms one `catalogue.taxonomy_terms` event may
	 * carry. One queue row is one request body, and a term serialises to
	 * roughly 250–350 bytes (a long description pushes it further), so 400
	 * terms stay around 140 KB — an order of magnitude under both the push
	 * batch budget and the app's 2 MB body limit even for pathological
	 * descriptions. A bigger taxonomy is split into numbered chunks sharing a
	 * snapshot id: the app stages chunks and applies nothing until the set is
	 * complete, so a split can never be mistaken for a smaller tree.
	 */
	const TAXONOMY_SNAPSHOT_CHUNK_TERMS = 400;

	/**
	 * How long one cron run may spend pushing, in seconds.
	 *
	 * 1.2.x pushed exactly one batch per run: 50 events every five minutes is
	 * 600 an hour, so a first-time export of a modest catalogue (800 products
	 * with variations, 300 customers, a week of orders) took the better part
	 * of a day to arrive — and on a traffic-driven WP-Cron, days. That is
	 * exactly what "the app never got all my data" looked like from the
	 * owner's side. The loop keeps the per-request caps (rows, bytes) and
	 * adds a wall-clock budget, so one run drains as much as the host's PHP
	 * limit tolerates and the next run picks up the rest — the queue is
	 * durable, so a run killed mid-loop loses nothing. 24 seconds stays
	 * under the 60-second cron lock and under the common 30–60 s
	 * max_execution_time with room for the pull phase.
	 */
	const PUSH_TIME_BUDGET_SECONDS = 24;

	/**
	 * How long one cron event may spend reading the catalogue before it saves
	 * its place and schedules the rest. A full export of ~1,300 products took
	 * about 216 s in one go (≈165 ms a product), which is over Coolify's 300 s
	 * task timeout as soon as another event is due, and blocked the fast lane
	 * for its whole length. 18 s keeps one tick under the ~25 s a request or a
	 * cron event is expected to stay inside.
	 */
	const EXPORT_TIME_BUDGET_SECONDS = 18;

	/** Products read per query — small, so the time budget is checked often. */
	const PRODUCT_EXPORT_BATCH = 20;

	/** An export nobody finished within this many seconds is abandoned and restarted. */
	const PRODUCT_EXPORT_MAX_AGE_SECONDS = DAY_IN_SECONDS;

	public static function init() {
		// Every cron hook is bound unconditionally, before the `enabled` check
		// below and outside any per-entity toggle: each run_* method re-reads
		// the settings itself, so binding one behind a toggle would leave the
		// sweep unregistered for a request that loaded before a handshake
		// turned that toggle on — a schedule with nothing listening.
		add_action( POS_CONNECTOR_CRON_HOOK, array( __CLASS__, 'run' ) );
		add_action( POS_CONNECTOR_CRON_RESYNC_PRODUCTS, array( __CLASS__, 'run_resync_products' ) );
		add_action( POS_CONNECTOR_CRON_RESYNC_ORDERS, array( __CLASS__, 'run_resync_orders' ) );
		// The daily backfills: the customer book and the content mirror. They
		// cover accounts and posts created by an importer, a migration, or any
		// path where a hook never fired.
		add_action( POS_CONNECTOR_CRON_RESYNC_CUSTOMERS, array( __CLASS__, 'run_resync_customers' ) );
		add_action( POS_CONNECTOR_CRON_RESYNC_CONTENT, array( __CLASS__, 'run_resync_content' ) );
		// A large customer export continues in bounded WP-Cron batches, with its
		// run id and cursor kept separately so concurrent runs cannot overwrite.
		add_action( 'pos_connector_customer_export_continue', array( __CLASS__, 'continue_customer_export' ), 10, 1 );
		// The same for the catalogue (1.6.19): one resync used to be a single
		// ~200 s request on a 1,300-product store.
		add_action( POS_CONNECTOR_CRON_PRODUCT_EXPORT, array( __CLASS__, 'continue_product_export' ), 10, 1 );
		// And for the content/order walks (#1206): a slice that ran out of
		// budget leaves a cursor, and this event finishes the walk minutes
		// later instead of waiting for tomorrow's resync to find it expired.
		add_action( POS_CONNECTOR_CRON_CONTENT_EXPORT, array( __CLASS__, 'continue_content_export' ) );
		// The rest of a variation family whose save exceeded one bounded page
		// (#1206 PERF-02). Same idea as the export continuations above.
		add_action( self::VARIATION_FANOUT_HOOK, array( __CLASS__, 'continue_variation_fanout' ), 10, 1 );
		// The next slice of an open media generation (#1206 PERF-05).
		add_action( self::MEDIA_SNAPSHOT_HOOK, array( __CLASS__, 'continue_media_snapshot' ), 10, 1 );
		// A button press, run by cron instead of inside the admin request.
		add_action( POS_CONNECTOR_CRON_MANUAL_JOB, array( __CLASS__, 'run_manual_job' ), 10, 1 );
		// The cron probe (#1206): its callback running at all is the evidence
		// that a scheduler invocation executed a due event. Bound before the
		// `enabled` check below, like every other cron hook, so a store that
		// disabled sync locally can still be told whether its cron works.
		add_action( POS_CONNECTOR_CRON_PROBE, array( __CLASS__, 'run_cron_probe' ), 10, 1 );

		$settings = pos_connector_settings();
		if ( ! empty( $settings['enabled'] ) && ! empty( $settings['sync_customers'] ) && self::customer_export_recovery_due() ) {
			// Recover exports that were paused, missed by WP-Cron, or interrupted
			// while this plugin was disabled; the persisted keyset is authoritative.
			self::schedule_pending_customer_exports();
		}
		if ( empty( $settings['enabled'] ) ) {
			return;
		}

		if ( ! empty( $settings['sync_orders'] ) ) {
			add_action( 'woocommerce_create_refund', array( __CLASS__, 'record_refund_restock_intent' ), 20, 2 );
			// `woocommerce_new_order` fires for admin-created orders too, and
			// `checkout_order_processed` for the storefront path; both funnel
			// here, and the app's delivery-id dedup makes the overlap free.
			add_action( 'woocommerce_new_order', array( __CLASS__, 'on_order_changed' ), 20, 1 );
			add_action( 'woocommerce_checkout_order_processed', array( __CLASS__, 'on_order_changed' ), 20, 1 );
			add_action( 'woocommerce_order_status_changed', array( __CLASS__, 'on_order_status_changed' ), 20, 4 );
			add_action( 'woocommerce_order_refunded', array( __CLASS__, 'on_order_refunded' ), 20, 2 );
		}

		if ( ! empty( $settings['sync_products'] ) ) {
			add_action( 'woocommerce_update_product', array( __CLASS__, 'on_product_changed' ), 20, 1 );
			add_action( 'woocommerce_new_product', array( __CLASS__, 'on_product_changed' ), 20, 1 );
			// A variation saved on its own (from the product data metabox, or
			// by a bulk editor) fires no parent hook at all, so without this
			// a price changed on one variation never reached the app.
			add_action( 'woocommerce_new_product_variation', array( __CLASS__, 'on_product_changed' ), 20, 1 );
			add_action( 'woocommerce_update_product_variation', array( __CLASS__, 'on_product_changed' ), 20, 1 );
			// A variation deleted leaves the app holding a sellable row for
			// something the store no longer sells. Push the parent so the app
			// can reconcile the family.
			add_action( 'woocommerce_delete_product_variation', array( __CLASS__, 'on_variation_deleted' ), 20, 1 );
			// Issue #939 TAX-11 — term-level hooks. Before these, a category
			// renamed at 09:00 reached the app at the next full catalogue
			// sweep, and a category deleted at 09:01 kept ghosting the
			// taxonomy mirror until then. WordPress fires these for every
			// taxonomy (including product_cat, product_tag, pa_* and any
			// custom one); the handler keeps only the product taxonomies and
			// enqueues a fresh snapshot of that ONE taxonomy, which the queue
			// coalesces by (topic, taxonomy) — ten term edits in a minute are
			// one pending row carrying the latest tree. The full sweeps still
			// run, as the reconciliation backstop for a missed hook.
			add_action( 'created_term', array( __CLASS__, 'on_term_created' ), 20, 3 );
			add_action( 'edited_term', array( __CLASS__, 'on_term_edited' ), 20, 3 );
			// `deleted_term` fires AFTER the delete, so the snapshot it
			// builds no longer contains the removed term — `delete_term`
			// (before) would have re-sent it as alive.
			add_action( 'deleted_term', array( __CLASS__, 'on_term_deleted' ), 20, 4 );
		}

		if ( ! empty( $settings['sync_customers'] ) ) {
			add_action( 'woocommerce_created_customer', array( __CLASS__, 'on_customer_changed' ), 20, 1 );
			add_action( 'woocommerce_update_customer', array( __CLASS__, 'on_customer_changed' ), 20, 1 );
			// Core profile and importer/meta hooks cover customer changes that do
			// not pass through Woo's CRUD screen. The handler filters out unrelated
			// users and sensitive metadata before queueing a store snapshot.
			add_action( 'profile_update', array( __CLASS__, 'on_customer_changed' ), 20, 1 );
			add_action( 'user_register', array( __CLASS__, 'on_customer_changed' ), 20, 1 );
			add_action( 'added_user_meta', array( __CLASS__, 'on_customer_meta_changed' ), 20, 4 );
			add_action( 'updated_user_meta', array( __CLASS__, 'on_customer_meta_changed' ), 20, 4 );
			add_action( 'deleted_user_meta', array( __CLASS__, 'on_customer_meta_changed' ), 20, 4 );
			add_action( 'delete_user', array( __CLASS__, 'on_customer_deleted' ), 20, 1 );
		}

		// WordPress core content (posts, pages, media) belongs to the WP
		// Manager itself, not the WooCommerce «sync products» switch. Keeping
		// these hooks behind that commerce toggle made page edits silently
		// stop arriving whenever a store intentionally disabled catalogue
		// sync. Transitions cover posts/pages; attachments have their own add,
		// edit and delete hooks. Permanent deletion is distinct from trash:
		// trash remains visible with status=trash, deletion removes the mirror.
		add_action( 'transition_post_status', array( __CLASS__, 'on_post_status_changed' ), 20, 3 );
		add_action( 'add_attachment', array( __CLASS__, 'on_attachment_changed' ), 20, 1 );
		add_action( 'edit_attachment', array( __CLASS__, 'on_attachment_changed' ), 20, 1 );
		add_action( 'before_delete_post', array( __CLASS__, 'on_post_deleted' ), 20, 2 );
		add_action( 'delete_attachment', array( __CLASS__, 'on_attachment_deleted' ), 20, 2 );
	}

	// -----------------------------------------------------------------------
	// WordPress -> POS: observe and enqueue
	// -----------------------------------------------------------------------

	public static function on_order_changed( $order_id ) {
		self::enqueue_order( $order_id, 'order.created' );
	}

	/**
	 * A status change is sent as `order.updated` — except the transition into a
	 * paid state, which is sent as `order.created`.
	 *
	 * That is not a quirk: the app records an online order as a completed sale
	 * with its payment, so the event that *should* create it is the one where
	 * money actually moved, not the one where a pending cart row appeared.
	 */
	public static function on_order_status_changed( $order_id, $from, $to, $order = null ) {
		$paid_states = array( 'processing', 'completed' );
		$topic       = in_array( $to, $paid_states, true ) && ! in_array( $from, $paid_states, true )
			? 'order.created'
			: 'order.updated';
		self::enqueue_order( $order_id, $topic );
	}

	public static function on_order_refunded( $order_id, $refund_id ) {
		$refund = wc_get_order( $refund_id );
		if ( ! $refund ) {
			return;
		}
		self::safe_enqueue_callable(
			'refund.created',
			$refund_id,
			static function () use ( $refund, $order_id ) {
				return self::refund_payload( $refund, $order_id );
			}
		);
	}

	public static function on_product_changed( $product_id ) {
		if ( self::already_seen( 'product', $product_id ) ) {
			return;
		}
		$product = wc_get_product( $product_id );
		if ( ! $product ) {
			return;
		}
		self::safe_enqueue_callable(
			'product.updated',
			$product_id,
			static function () use ( $product ) {
				return self::product_payload( $product );
			}
		);

		// A variable product saved from the admin screen rewrites all of its
		// children, and WooCommerce fires no hook for the ones it changed.
		// Enqueue them here, because a variation's price is the one number
		// the app must not be stale about.
		if ( $product->is_type( 'variable' ) ) {
			self::enqueue_variations( $product->get_id() );
		}
	}

	/**
	 * A variation was deleted. Send its parent, not the variation.
	 *
	 * There is no payload to send for something that no longer exists, but the
	 * app is still mapping a sellable row to that variation id. A parent push
	 * is the signal to reconcile the family without a second event type.
	 */
	public static function on_variation_deleted( $variation_id ) {
		$variation = wc_get_product( $variation_id );
		$parent_id = $variation ? $variation->get_parent_id() : 0;
		if ( ! $parent_id ) {
			// The row is already gone; fall back to the post's parent.
			$post = get_post( $variation_id );
			$parent_id = $post ? (int) $post->post_parent : 0;
		}
		if ( ! $parent_id ) {
			return;
		}
		$parent = wc_get_product( $parent_id );
		if ( ! $parent ) {
			return;
		}
		self::safe_enqueue_callable(
			'product.updated',
			$parent_id,
			static function () use ( $parent ) {
				return self::product_payload( $parent );
			}
		);
	}

	public static function on_customer_changed( $customer_id, $deduplicate = true ) {
		$customer_id = absint( $customer_id );
		if (
			! $customer_id || ! self::is_customer_user( $customer_id ) ||
			( $deduplicate && self::already_seen( 'customer', $customer_id ) )
		) {
			return;
		}
		$customer = new WC_Customer( $customer_id );
		if ( ! $customer->get_id() ) {
			return;
		}
		self::safe_enqueue_callable(
			'customer.updated',
			$customer_id,
			static function () use ( $customer ) {
				return self::customer_payload( $customer );
			}
		);
	}

	/**
	 * WordPress importer/profile-meta paths often bypass Woo's customer CRUD
	 * hooks. Only customer fields that contribute to the synchronized snapshot
	 * cause a refresh; consent and unrelated account metadata are never copied.
	 */
	public static function on_customer_meta_changed( $meta_id, $user_id, $meta_key, $meta_value = null ) {
		$customer_meta_keys = array(
			'first_name',
			'last_name',
			'billing_first_name',
			'billing_last_name',
			'billing_address_1',
			'billing_city',
			'billing_email',
			'billing_phone',
			'_last_order',
			'_order_count',
		);
		if ( in_array( (string) $meta_key, $customer_meta_keys, true ) ) {
			// The first account hook may have queued a partial profile before
			// WooCommerce writes billing metadata. Requeue without the request-local
			// guard; the durable queue coalesces pending snapshots by identity and
			// retains the final values rather than freezing the first payload.
			self::on_customer_changed( $user_id, false );
		}
	}

	/** A genuine WooCommerce account or recorded shopper, not an arbitrary WP user. */
	private static function is_customer_user( $user_id ) {
		$user_id = absint( $user_id );
		$user    = $user_id ? get_userdata( $user_id ) : false;
		if ( ! $user ) {
			return false;
		}
		if ( array_intersect( array( 'customer', 'subscriber' ), (array) $user->roles ) ) {
			return true;
		}
		return metadata_exists( 'user', $user_id, '_last_order' ) || (int) get_user_meta( $user_id, '_order_count', true ) > 0;
	}

	/** Preserve remote identity tombstones without removing local CRM history. */
	public static function on_customer_deleted( $customer_id ) {
		$customer_id = absint( $customer_id );
		if ( ! $customer_id || ! self::is_customer_user( $customer_id ) ) {
			return;
		}
		POS_Connector_Queue::enqueue(
			'customer.deleted',
			$customer_id,
			array(
				'id'         => $customer_id,
				'deleted_at' => gmdate( 'c' ),
			)
		);
	}

	// -----------------------------------------------------------------------
	// WordPress content: posts, pages, media
	// -----------------------------------------------------------------------

	/** The post types the content mirror cares about. Products are NOT here — they go through Woo hooks. */
	private static function mirrored_post_types() {
		return array( 'post', 'page' );
	}

	/**
	 * A post/page transitioned status (created, published, updated, trashed,
	 * restored). One hook covers all of them — `save_post` would need three
	 * save paths and miss trash/restore.
	 */
	public static function on_post_status_changed( $new_status, $old_status, $post ) {
		if ( ! $post || is_wp_error( $post ) ) {
			return;
		}
		if ( ! in_array( $post->post_type, self::mirrored_post_types(), true ) ) {
			return;
		}
		// Auto-drafts and revisions are noise, not content.
		if ( 'auto-draft' === $new_status || wp_is_post_revision( $post ) ) {
			return;
		}
		if ( self::already_seen( 'content:' . $post->post_type, $post->ID ) ) {
			return;
		}
		// Trash and restore both go as `content.updated`: the payload's own
		// `status` field carries 'trash'/'publish', and the queue's
		// (topic, remote_id) dedup means a trash followed by a restore in the
		// same sweep sends the latest state rather than two fighting events.
		self::safe_enqueue_callable(
			'content.updated',
			$post->post_type . ':' . $post->ID,
			static function () use ( $post ) {
				return self::content_payload( $post );
			}
		);
	}

	/** A media attachment was uploaded or its title/metadata was edited. */
	public static function on_attachment_changed( $attachment_id ) {
		if ( self::already_seen( 'content:attachment', $attachment_id ) ) {
			return;
		}
		$post = get_post( $attachment_id );
		if ( ! $post || 'attachment' !== $post->post_type ) {
			return;
		}
		self::safe_enqueue_callable(
			'content.updated',
			'attachment:' . $attachment_id,
			static function () use ( $post ) {
				return self::content_payload( $post );
			}
		);
	}

	/** A post/page is about to be permanently deleted (trash is an update). */
	public static function on_post_deleted( $post_id, $post ) {
		if ( ! $post || 'attachment' === $post->post_type || ! in_array( $post->post_type, self::mirrored_post_types(), true ) ) {
			return;
		}
		if ( self::already_seen( 'content:deleted:' . $post->post_type, $post_id ) ) {
			return;
		}
		POS_Connector_Queue::enqueue(
			'content.deleted',
			$post->post_type . ':' . $post_id,
			array(
				'id'   => (int) $post_id,
				'type' => $post->post_type,
			)
		);
	}

	/** An attachment is about to be permanently deleted. */
	public static function on_attachment_deleted( $attachment_id, $post = null ) {
		$post = $post ? $post : get_post( $attachment_id );
		if ( ! $post || 'attachment' !== $post->post_type ) {
			return;
		}
		if ( self::already_seen( 'content:deleted:attachment', $attachment_id ) ) {
			return;
		}
		POS_Connector_Queue::enqueue(
			'content.deleted',
			'attachment:' . $attachment_id,
			array(
				'id'   => (int) $attachment_id,
				'type' => 'attachment',
				'revision' => self::next_content_revision(),
				'operation_id' => (string) get_post_meta( $attachment_id, '_pos_operation_id', true ),
			)
		);
	}

	/**
	 * One post/page/attachment in the app's content-payload shape — the
	 * WordPress core REST fields the manager app reads.
	 */
	private static function media_payload_lock( $id ) {
		global $wpdb;
		// Old MySQL GET_LOCK silently releases another lock on this connection,
		// which would defeat the enclosing create-operation idempotency lock.
		$server = $wpdb->db_server_info();
		if ( false !== stripos( $server, 'MariaDB' ) ) {
			if ( ! preg_match( '/([0-9]+\.[0-9]+\.[0-9]+)-MariaDB/i', $server, $match ) || version_compare( $match[1], '10.0.2', '<' ) ) throw new Exception( 'media_requires_modern_mysql' );
		} elseif ( version_compare( $wpdb->db_version(), '5.7.5', '<' ) ) throw new Exception( 'media_requires_modern_mysql' );
		return 'pos_payload_' . substr( hash( 'sha256', $wpdb->prefix . ':' . (int) $id ), 0, 48 );
	}

	public static function content_payload( $post ) {
		if ( 'attachment' !== $post->post_type ) return self::build_content_payload( $post );
		global $wpdb;
		$lock = self::media_payload_lock( $post->ID );
		if ( '1' !== (string) $wpdb->get_var( $wpdb->prepare( 'SELECT GET_LOCK(%s, 5)', $lock ) ) ) throw new Exception( 'media_payload_busy' );
		try {
			// Serialize all producers *before* reading, not just the clock
			// increment. A previously cached post must not get a newer revision.
			clean_post_cache( $post->ID );
			$fresh = get_post( $post->ID );
			if ( ! $fresh ) throw new Exception( 'attachment_not_found' );
			return self::build_content_payload( $fresh );
		} finally { $wpdb->get_var( $wpdb->prepare( 'SELECT RELEASE_LOCK(%s)', $lock ) ); }
	}

	/** Media in the inbound connector is a source reference, never an inline file. */
	public static function source_media_url( $url ) {
		if ( ! is_string( $url ) || strlen( $url ) > 4096 || ! preg_match( '~\Ahttps?://~i', $url ) ) {
			return '';
		}
		return esc_url_raw( $url, array( 'http', 'https' ) );
	}

	private static function build_content_payload( $post ) {
		$payload = array(
			'id'            => (int) $post->ID,
			'type'          => 'attachment' === $post->post_type ? 'attachment' : $post->post_type,
			'status'        => $post->post_status,
			'slug'          => $post->post_name,
			'link'          => get_permalink( $post->ID ) ?: '',
			'date'          => $post->post_date ? mysql2date( DATE_ATOM, $post->post_date ) : null,
			'date_modified' => $post->post_modified ? mysql2date( DATE_ATOM, $post->post_modified ) : null,
			'title'         => array(
				'rendered' => get_the_title( $post ),
				'raw'      => $post->post_title,
			),
			'author_name'   => get_the_author_meta( 'display_name', (int) $post->post_author ),
		);

		if ( 'attachment' === $post->post_type ) {
			$payload['revision'] = self::next_content_revision();
			update_post_meta( $post->ID, '_pos_content_revision', $payload['revision'] );
			$payload['excerpt'] = array( 'raw' => $post->post_excerpt );
			$payload['content'] = array( 'raw' => $post->post_content );
			$file = get_attached_file( $post->ID );
			$payload['filename'] = $file ? wp_basename( $file ) : '';
			$payload['filesize'] = $file && is_file( $file ) ? filesize( $file ) : null;
			$payload['source_url'] = self::source_media_url( wp_get_attachment_url( $post->ID ) );
			$payload['mime_type']  = $post->post_mime_type;
			$metadata = wp_get_attachment_metadata( $post->ID );
			$thumb = wp_get_attachment_image_src( $post->ID, 'thumbnail' );
			$payload['media_details'] = array( 'width' => isset( $metadata['width'] ) ? (int) $metadata['width'] : null, 'height' => isset( $metadata['height'] ) ? (int) $metadata['height'] : null, 'sizes' => array( 'thumbnail' => array( 'source_url' => $thumb ? self::source_media_url( $thumb[0] ) : '' ) ) );
			$payload['media_type'] = strtok( (string) $post->post_mime_type, '/' ) ?: 'file';
			$payload['alt_text']   = get_post_meta( $post->ID, '_wp_attachment_image_alt', true );
			// Only present on the file this store received from a
			// `media_create` job (apply_media_create() stamps this meta
			// right after the sideload): what lets the app's Media Library
			// tell "the file I pushed just landed as attachment #123" apart
			// from every other attachment this same event fires for — a
			// site owner's own upload, or a later edit of either.
			$operation_id = get_post_meta( $post->ID, '_pos_operation_id', true );
			if ( $operation_id ) {
				$payload['operation_id'] = (string) $operation_id;
			}
		} else {
			// Excerpt/content are delivered raw so the manager's editor can
			// round-trip them; rendered HTML lives on the public site.
			if ( empty( pos_connector_settings()['on_demand_post_body'] ) || ! in_array( $post->post_type, array( 'post', 'page' ), true ) ) {
				$payload['content'] = $post->post_content;
			}
			$payload['excerpt']     = $post->post_excerpt;
			// The publish instant in UTC, so the app can show a scheduled post's
			// own time instead of guessing it from the modification date.
			// The terms this post currently carries, by id — what the editor
			// checks in its picker before the owner changes anything.
			$payload['categories']  = 'post' === $post->post_type ? wp_get_post_categories( $post->ID ) : array();
			$payload['tags']        = 'post' === $post->post_type ? wp_get_post_tags( $post->ID, array( 'fields' => 'ids' ) ) : array();
			$payload['date_gmt']    = $post->post_date_gmt && '0000-00-00 00:00:00' !== $post->post_date_gmt
				? str_replace( ' ', 'T', $post->post_date_gmt )
				: null;
			// The featured image by id, not by URL: the picture itself arrives
			// with the media sync, and the app resolves this id against its own
			// attachment mirror. 0 when the post has none, which the app reads as
			// "no image" — never as "unknown image". */
			$payload['featured_media'] = (int) get_post_thumbnail_id( $post );
			// Same echo as the attachment branch: only a post this store created
			// from a `post_upsert` job carries the meta, so the app can tell "the
			// create I queued landed as post #123" from a post written by hand.
			$operation_id = get_post_meta( $post->ID, '_pos_operation_id', true );
			if ( $operation_id ) {
				$payload['operation_id'] = (string) $operation_id;
			}
		}
		return $payload;
	}

	/** A DB-serialized, durable clock. Never use second-resolution WP dates for
	 * ordering two edits/trash events within the same second.
	 */
	private static function next_content_revision() {
		global $wpdb;
		$wpdb->query( "INSERT IGNORE INTO {$wpdb->options} (option_name, option_value, autoload) VALUES ('pos_content_revision', '0', 'no')" );
		if ( false === $wpdb->query( "UPDATE {$wpdb->options} SET option_value = LAST_INSERT_ID(CAST(option_value AS UNSIGNED) + 1) WHERE option_name = 'pos_content_revision'" ) ) {
			throw new Exception( 'content_revision_failed' );
		}
		return (string) $wpdb->get_var( 'SELECT LAST_INSERT_ID()' );
	}

	private static function already_seen( $kind, $id ) {
		$key = $kind . ':' . $id;
		if ( isset( self::$seen[ $key ] ) ) {
			return true;
		}
		self::$seen[ $key ] = true;
		return false;
	}

	private static function enqueue_order( $order_id, $topic ) {
		$order = wc_get_order( $order_id );
		// A refund is a `WC_Order_Refund`, not a sale: it has its own
		// `refund.created` event. Treating it as an order reaches
		// `get_refunds()` on a refund and the request dies mid-cycle.
		if ( ! $order || 'shop_order' !== $order->get_type() || $order->get_status() === 'trash' ) {
			return;
		}
		self::safe_enqueue_callable(
			$topic,
			$order_id,
			static function () use ( $order ) {
				return self::order_payload( $order );
			}
		);
	}

	/**
	 * Enqueue without letting sync errors abort a WooCommerce admin save.
	 *
	 * @return int Queue row id, or 0 when skipped or failed.
	 */
	private static function safe_enqueue( $topic, $remote_id, array $payload ) {
		try {
			return POS_Connector_Queue::enqueue( $topic, $remote_id, $payload );
		} catch ( \Throwable $e ) {
			POS_Connector_Log::error(
				'enqueue',
				sprintf(
					'%s:%s — %s',
					(string) $topic,
					(string) $remote_id,
					$e->getMessage()
				)
			);
			return 0;
		}
	}

	/** @return int Queue row id, or 0 when payload build or enqueue failed. */
	private static function safe_enqueue_callable( $topic, $remote_id, callable $build_payload ) {
		try {
			$payload = $build_payload();
			if ( ! is_array( $payload ) ) {
				return 0;
			}
			return self::safe_enqueue( $topic, $remote_id, $payload );
		} catch ( \Throwable $e ) {
			POS_Connector_Log::error(
				'enqueue',
				sprintf(
					'%s:%s — %s',
					(string) $topic,
					(string) $remote_id,
					$e->getMessage()
				)
			);
			return 0;
		}
	}

	/** Queue every child of a variable product as its own event. */
	private static function enqueue_variations( $parent_id ) {
		$ids = self::enqueue_variation_page( $parent_id, 0 );
		if ( count( $ids ) < self::VARIATION_FANOUT_PAGE ) {
			// The whole family fitted in one page: nothing left to schedule.
			delete_option( self::variation_fanout_state_key( $parent_id ) );
			return;
		}
		self::schedule_variation_fanout( $parent_id, end( $ids ) );
	}

	/**
	 * Enqueue one bounded page of a variation family, starting after $after_id.
	 *
	 * Keyset by post id rather than `offset`: a variation deleted mid-walk (the
	 * admin screen can do that while the slices run) would shift an offset and
	 * silently skip the next child, whereas `ID > cursor` cannot. The query is
	 * against the variations table alone — hydrating the products happens below,
	 * one bounded page at a time.
	 *
	 * @return int[] The variation ids this page covered, ascending. A short page
	 *               is the signal that the family ends here.
	 */
	private static function enqueue_variation_page( $parent_id, $after_id ) {
		global $wpdb;
		$ids = array_map(
			'absint',
			(array) $wpdb->get_col(
				$wpdb->prepare(
					"SELECT ID FROM {$wpdb->posts}
						WHERE post_parent = %d AND post_type = 'product_variation' AND ID > %d
						ORDER BY ID ASC LIMIT %d",
					absint( $parent_id ),
					absint( $after_id ),
					self::VARIATION_FANOUT_PAGE
				)
			)
		);
		foreach ( $ids as $child_id ) {
			$child = wc_get_product( $child_id );
			if ( ! $child ) {
				continue;
			}
			self::safe_enqueue_callable(
				'product.updated',
				$child_id,
				static function () use ( $child ) {
					return self::product_payload( $child );
				}
			);
		}
		return $ids;
	}

	/** Continue a variation fan-out the inline page could not finish. */
	public static function continue_variation_fanout( $parent_id ) {
		$parent_id = absint( $parent_id );
		if ( ! $parent_id ) {
			return;
		}
		$settings = pos_connector_settings();
		if ( empty( $settings['enabled'] ) || empty( $settings['sync_products'] ) ) {
			// Sync was switched off while the family was still being walked. Stop
			// here: whatever is already queued keeps its rows, and the next save
			// that matters re-arms the walk.
			delete_option( self::variation_fanout_state_key( $parent_id ) );
			return;
		}
		$state_key = self::variation_fanout_state_key( $parent_id );
		$cursor    = absint( get_option( $state_key, 0 ) );
		$ids       = self::enqueue_variation_page( $parent_id, $cursor );
		if ( count( $ids ) < self::VARIATION_FANOUT_PAGE ) {
			delete_option( $state_key );
			return;
		}
		self::schedule_variation_fanout( $parent_id, end( $ids ) );
	}

	private static function variation_fanout_state_key( $parent_id ) {
		return 'pos_connector_variation_fanout_' . absint( $parent_id );
	}

	/**
	 * One single event per parent; never two.
	 *
	 * The cursor is the resume point, so a second save landing while a fan-out
	 * is pending cannot start a parallel walk: it re-arms the same event, which
	 * carries the newest cursor, and the remaining children are enqueued with
	 * whatever state they have by the time their slice runs.
	 */
	private static function schedule_variation_fanout( $parent_id, $cursor ) {
		$parent_id = absint( $parent_id );
		$cursor    = absint( $cursor );
		if ( ! $parent_id || ! $cursor ) {
			return;
		}
		update_option( self::variation_fanout_state_key( $parent_id ), $cursor, false );
		if ( wp_next_scheduled( self::VARIATION_FANOUT_HOOK, array( $parent_id ) ) ) {
			return;
		}
		if ( false === wp_schedule_single_event( time() + self::VARIATION_FANOUT_DELAY, self::VARIATION_FANOUT_HOOK, array( $parent_id ) ) ) {
			POS_Connector_Log::error(
				'export',
				sprintf( 'زمان‌بندی ادامهٔ ارسال تنوع‌های محصول %d انجام نشد.', $parent_id )
			);
		}
	}

	// -----------------------------------------------------------------------
	// Payload builders — WooCommerce REST shapes, as the app already reads them
	// -----------------------------------------------------------------------

	/**
	 * One order, in WooCommerce's own REST shape.
	 *
	 * Every line carries `product_id` **and** `variation_id`, named exactly as
	 * WooCommerce's REST API names them. `WC_Order_Item_Product::get_product()`
	 * returns the variation when there is one, so a payload built from it alone
	 * put the variation's id in `product_id` — the opposite of what a webhook
	 * for the same order sends. See the class comment.
	 */
	public static function order_payload( $order ) {
		$items = array();
		foreach ( $order->get_items() as $item ) {
			if ( ! is_callable( array( $item, 'get_product_id' ) ) ) {
				continue;
			}
			$product      = $item->get_product();
			$product_id   = (int) $item->get_product_id();
			$variation_id = (int) $item->get_variation_id();

			// Some extensions build line items without setting the parent id.
			// Deriving it from the product keeps the two doors agreeing even
			// then, rather than emitting a variation with no parent at all.
			if ( $variation_id > 0 && $product_id <= 0 && $product ) {
				$product_id = (int) $product->get_parent_id();
			}

			$items[] = array(
				'id'           => $item->get_id(),
				'product_id'   => $product_id,
				'variation_id' => $variation_id,
				'name'         => $item->get_name(),
				'quantity'     => $item->get_quantity(),
				'price'        => (string) $order->get_item_subtotal( $item, false, false ),
				'total'        => (string) $item->get_total(),
				'subtotal'     => (string) $item->get_subtotal(),
				'total_tax'    => (string) $item->get_total_tax(),
				'sku'          => $product ? $product->get_sku() : '',
				'meta_data'    => self::public_order_item_meta( $item ),
				// The parent's name, so the app can label a variation line the
				// way the customer saw it.
				'parent_name'  => $product && $product->get_parent_id() ? get_the_title( $product->get_parent_id() ) : '',
			);
		}

		$shipping_lines = array();
		foreach ( $order->get_items( 'shipping' ) as $line ) {
			$shipping_lines[] = array( 'method_id' => $line->get_method_id(), 'method_title' => $line->get_method_title(), 'total' => (string) $line->get_total(), 'total_tax' => (string) $line->get_total_tax() );
		}
		$fee_lines = array();
		foreach ( $order->get_items( 'fee' ) as $line ) {
			$fee_lines[] = array( 'name' => $line->get_name(), 'total' => (string) $line->get_total(), 'total_tax' => (string) $line->get_total_tax() );
		}
		$coupon_lines = array();
		foreach ( $order->get_items( 'coupon' ) as $line ) {
			$coupon_lines[] = array( 'code' => $line->get_code(), 'discount' => (string) $line->get_discount(), 'discount_tax' => (string) $line->get_discount_tax() );
		}
		$refunds = array();
		foreach ( $order->get_refunds() as $refund ) {
			$refunds[] = array( 'id' => $refund->get_id(), 'total' => (string) $refund->get_total() );
		}
		// Shipment Tracking extension metadata only. Do not export arbitrary
		// private order meta, gateway credentials, internal notes or guessed IDs.
		$shipments = array();
		$tracking = $order->get_meta( '_wc_shipment_tracking_items', true );
		foreach ( is_array( $tracking ) ? $tracking : array() as $shipment ) {
			if ( ! is_array( $shipment ) || empty( $shipment['tracking_number'] ) ) { continue; }
			$shipments[] = array(
				'tracking_number' => sanitize_text_field( $shipment['tracking_number'] ),
				'tracking_provider' => sanitize_text_field( isset( $shipment['tracking_provider'] ) ? $shipment['tracking_provider'] : '' ),
				'custom_tracking_provider' => sanitize_text_field( isset( $shipment['custom_tracking_provider'] ) ? $shipment['custom_tracking_provider'] : '' ),
			);
		}

		return array(
			'id'             => $order->get_id(),
			'number'         => $order->get_order_number(),
			'status'         => $order->get_status(),
			'currency'       => $order->get_currency(),
			'currency_decimals' => wc_get_price_decimals(),
			'total'          => (string) $order->get_total(),
			'total_tax'      => (string) $order->get_total_tax(),
			'shipping_total' => (string) $order->get_shipping_total(),
			'shipping_tax'   => (string) $order->get_shipping_tax(),
			'discount_tax'   => (string) $order->get_discount_tax(),
			'total_refunded' => (string) $order->get_total_refunded(),
			'discount_total' => (string) $order->get_discount_total(),
			'payment_method' => $order->get_payment_method(),
			'payment_method_title' => $order->get_payment_method_title(),
			'customer_note'  => $order->get_customer_note(),
			'date_created'   => $order->get_date_created() ? $order->get_date_created()->date( DATE_ATOM ) : null,
			'date_paid'      => $order->get_date_paid() ? $order->get_date_paid()->date( DATE_ATOM ) : null,
			'date_modified'  => $order->get_date_modified() ? $order->get_date_modified()->date( DATE_ATOM ) : null,
			'customer_id'    => $order->get_customer_id(),
			'billing'        => array(
				'first_name' => $order->get_billing_first_name(),
				'last_name'  => $order->get_billing_last_name(),
				'phone'      => $order->get_billing_phone(),
				'email'      => $order->get_billing_email(),
				'company'    => $order->get_billing_company(),
				'address_1'  => $order->get_billing_address_1(),
				'city'       => $order->get_billing_city(),
				'address_2'  => $order->get_billing_address_2(),
				'state'      => $order->get_billing_state(),
				'postcode'   => $order->get_billing_postcode(),
				'country'    => $order->get_billing_country(),
			),
			'shipping'       => array(
				'first_name' => $order->get_shipping_first_name(), 'last_name' => $order->get_shipping_last_name(),
				'company' => $order->get_shipping_company(),
				'phone' => is_callable( array( $order, 'get_shipping_phone' ) ) ? $order->get_shipping_phone() : '',
				'address_1' => $order->get_shipping_address_1(), 'address_2' => $order->get_shipping_address_2(),
				'city' => $order->get_shipping_city(), 'state' => $order->get_shipping_state(),
				'postcode' => $order->get_shipping_postcode(), 'country' => $order->get_shipping_country(),
			),
			'shipping_lines' => $shipping_lines, 'fee_lines' => $fee_lines, 'coupon_lines' => $coupon_lines,
			'refunds' => $refunds, 'shipments' => $shipments,
			'line_items'     => $items,
		);
	}

	/** Only public variation/display fields, not private line metadata. */
	private static function public_order_item_meta( $item ) {
		$out = array();
		foreach ( $item->get_meta_data() as $meta ) {
			$data = $meta->get_data();
			$key = isset( $data['key'] ) ? (string) $data['key'] : '';
			if ( '' === $key || '_' === substr( $key, 0, 1 ) || ! is_scalar( $data['value'] ) ) { continue; }
			$out[] = array( 'key' => $key, 'value' => sanitize_text_field( (string) $data['value'] ) );
		}
		return $out;
	}

	public static function record_refund_restock_intent( $refund, $args ) {
		$refund->update_meta_data( '_bizamiz_restock_items', ! empty( $args['restock_items'] ) ? 'yes' : 'no' );
	}

	public static function refund_payload( $refund, $parent_order_id ) {
		$items = array();
		foreach ( $refund->get_items() as $item ) {
			$product = $item->get_product();
			$items[] = array(
				'id'           => $item->get_id(),
				'product_id'   => is_callable( array( $item, 'get_product_id' ) ) ? (int) $item->get_product_id() : ( $product ? $product->get_id() : 0 ),
				'variation_id' => is_callable( array( $item, 'get_variation_id' ) ) ? (int) $item->get_variation_id() : 0,
				'name'         => $item->get_name(),
				// WooCommerce stores refunded quantities and totals as negative
				// numbers; the app expects the magnitude, so they are made
				// positive here rather than in three places on the other side.
				'quantity'     => abs( (int) $item->get_quantity() ),
				'total'        => (string) abs( (float) $item->get_total() ),
			);
		}

		return array(
			'id'           => $refund->get_id(),
			'order_id'     => (int) $parent_order_id,
			'parent_id'    => (int) $parent_order_id,
			'restock_items' => 'yes' === $refund->get_meta( '_bizamiz_restock_items', true ) ? true : ( 'no' === $refund->get_meta( '_bizamiz_restock_items', true ) ? false : null ),
			'amount'       => (string) abs( (float) $refund->get_amount() ),
			'reason'       => $refund->get_reason(),
			'date_created' => $refund->get_date_created() ? $refund->get_date_created()->date( DATE_ATOM ) : null,
			'line_items'   => $items,
		);
	}

	/**
	 * One product or variation's full identity, enough for the app to build an
	 * `items` row (retail) or a `menu_items` row (F&B) from it.
	 *
	 * A variable product's children are NOT embedded here — get_variation_ids
	 * during an export async-calls get_product for each child, so embedding
	 * them in the parent payload would (a) risk a timeout for a product with
	 * 100 SKU and (b) produce stale children when `woocommerce_update_product`
	 * fires only for the parent. Instead, the export loop enqueues a separate
	 * `product.updated` event for each child, and `product.updated` on a
	 * variable parent only carries the parent-level fields (name, sku,
	 * attributes) the app already needs to create `variant_parent` items.
	 */
		private static function product_taxonomies() {
			$taxonomies = array();
			foreach ( get_object_taxonomies( 'product', 'objects' ) as $taxonomy => $object ) {
				if ( in_array( $taxonomy, array( 'category', 'post_tag' ), true ) ) {
					continue;
				}
				if ( 'product_cat' === $taxonomy || 'product_tag' === $taxonomy || 0 === strpos( $taxonomy, 'pa_' ) || in_array( 'product', (array) $object->object_type, true ) ) {
					$taxonomies[ $taxonomy ] = $object;
				}
			}
			return $taxonomies;
		}

		private static function term_payload( $term ) {
			return array(
				'id'          => (int) $term->term_id,
				'taxonomy'    => $term->taxonomy,
				'parent'      => (int) $term->parent,
				'name'        => $term->name,
				'slug'        => $term->slug,
				'description' => $term->description,
				'count'       => (int) $term->count,
				'menu_order'  => (int) get_term_meta( $term->term_id, 'order', true ),
			);
		}

		private static function product_terms_payload( $post_id ) {
			$terms_by_taxonomy = array();
			foreach ( array_keys( self::product_taxonomies() ) as $taxonomy ) {
				$terms = wp_get_post_terms( $post_id, $taxonomy );
				if ( is_wp_error( $terms ) || empty( $terms ) ) {
					continue;
				}
				$terms_by_taxonomy[ $taxonomy ] = array_map( array( __CLASS__, 'term_payload' ), $terms );
			}
			return $terms_by_taxonomy;
		}

		/**
		 * Queue a full snapshot of every product taxonomy. The reconciliation
		 * backstop: targeted term-change events (TAX-11) keep the mirror fresh
		 * between sweeps, and this keeps them honest.
		 */
		private static function enqueue_taxonomy_snapshot() {
			$total = 0;
			foreach ( array_keys( self::product_taxonomies() ) as $taxonomy ) {
				$total += self::enqueue_taxonomy_snapshot_for( $taxonomy );
			}
			return $total;
		}

		/**
		 * Queue a full snapshot of ONE product taxonomy.
		 *
		 * Issue #939 TAX-15: the payload carries `generated_at` — the store-side
		 * moment this tree reflects. The app refuses a snapshot older than the
		 * one its mirror already holds, which is what stops a retried or
		 * reordered queue row from resurrecting terms a newer snapshot deleted.
		 * Snapshots too large for one request body are split into numbered
		 * chunks sharing one `snapshot_id`; the app stages chunks and applies
		 * the replace only when the set is complete.
		 *
		 * @return int How many terms were queued.
		 */
		private static function enqueue_taxonomy_snapshot_for( $taxonomy ) {
			try {
				$terms = get_terms(
					array(
						'taxonomy'   => $taxonomy,
						'hide_empty' => false,
					)
				);
				if ( is_wp_error( $terms ) ) {
					POS_Connector_Log::error(
						'taxonomy',
						sprintf( '%s — %s', (string) $taxonomy, $terms->get_error_message() )
					);
					return 0;
				}
				$payload_terms = array_map( array( __CLASS__, 'term_payload' ), (array) $terms );
				$total         = count( $payload_terms );
				$generated_at  = current_time( 'c', true );

				if ( $total <= self::TAXONOMY_SNAPSHOT_CHUNK_TERMS ) {
					POS_Connector_Queue::enqueue(
						'catalogue.taxonomy_terms',
						$taxonomy,
						array(
							'id'           => $taxonomy,
							'taxonomy'     => $taxonomy,
							'terms'        => $payload_terms,
							'generated_at' => $generated_at,
						)
					);
					return $total;
				}

				$snapshot_id = wp_generate_uuid4();
				$chunks      = array_chunk( $payload_terms, self::TAXONOMY_SNAPSHOT_CHUNK_TERMS );
				$chunk_count = count( $chunks );
				foreach ( $chunks as $chunk_index => $chunk_terms ) {
					// Keyed per chunk so the queue's (topic, remote_id)
					// coalescing cannot merge two chunks of one snapshot into
					// each other, while a re-run of the same snapshot still
					// refreshes its own pending chunks in place.
					POS_Connector_Queue::enqueue(
						'catalogue.taxonomy_terms',
						$taxonomy . '#' . $snapshot_id . '#' . $chunk_index,
						array(
							'id'           => $taxonomy,
							'taxonomy'     => $taxonomy,
							'terms'        => $chunk_terms,
							'generated_at' => $generated_at,
							'snapshot_id'  => $snapshot_id,
							'chunk_index'  => $chunk_index,
							'chunk_count'  => $chunk_count,
						)
					);
				}
				return $total;
			} catch ( \Throwable $e ) {
				POS_Connector_Log::error(
					'taxonomy',
					sprintf( '%s — %s', (string) $taxonomy, $e->getMessage() )
				);
				return 0;
			}
		}

		// -------------------------------------------------------------------
		// Term-level hooks (issue #939 TAX-11)
		//
		// `created_term`  fires as ( $term_id, $tt_id, $taxonomy ).
		// `edited_term`   fires as ( $term_id, $taxonomy, $tt_id ) — note the
		//                 swapped second argument, a WordPress inconsistency
		//                 these wrappers exist to absorb.
		// `deleted_term`  fires as ( $term, $tt_id, $taxonomy, $deleted_term ).
		// -------------------------------------------------------------------

		public static function on_term_created( $term_id, $tt_id, $taxonomy ) {
			self::maybe_enqueue_taxonomy_snapshot( $taxonomy );
		}

		public static function on_term_edited( $term_id, $taxonomy, $tt_id ) {
			self::maybe_enqueue_taxonomy_snapshot( $taxonomy );
		}

		public static function on_term_deleted( $term, $tt_id, $taxonomy, $deleted_term ) {
			self::maybe_enqueue_taxonomy_snapshot( $taxonomy );
		}

		/**
		 * Queue a targeted refresh for one product taxonomy after a term
		 * changed. Blog categories and post tags are ignored; a taxonomy this
		 * store does not attach to products never reaches the mirror anyway.
		 */
		private static function maybe_enqueue_taxonomy_snapshot( $taxonomy ) {
			if ( ! is_string( $taxonomy ) || '' === $taxonomy ) {
				return;
			}
			$product_taxonomies = self::product_taxonomies();
			if ( ! isset( $product_taxonomies[ $taxonomy ] ) ) {
				return;
			}
			// A bulk term operation fires the hook per term; one snapshot per
			// taxonomy per request is enough — the queue row it refreshes is
			// coalesced anyway, and rebuilding the whole tree per hook call
			// would spend the request on duplicate get_terms queries.
			if ( self::already_seen( 'taxonomy', $taxonomy ) ) {
				return;
			}
			self::enqueue_taxonomy_snapshot_for( $taxonomy );
		}

	/**
	 * Map one raw WooCommerce attribute entry to the REST-shaped array the app reads.
	 *
	 * Some stores (legacy data, imports) return plain strings or slug => string
	 * pairs instead of WC_Product_Attribute objects — product 13199 on zaniziba.com
	 * was one example of the fatal that caused when `get_id()` ran on a string.
	 *
	 * @param string|int $key  Attribute key from get_attributes().
	 * @param mixed      $attr Value from get_attributes().
	 * @return array|null REST-shaped attribute, or null when the entry is unusable.
	 */
	public static function rest_attribute_from_raw( $key, $attr ) {
		if ( is_array( $attr ) ) {
			return array(
				'id'        => 0,
				'name'      => isset( $attr['name'] ) ? (string) $attr['name'] : '',
				'position'  => 0,
				'visible'   => true,
				'variation' => true,
				'options'   => isset( $attr['value'] ) ? array_map( 'trim', explode( ',', (string) $attr['value'] ) ) : array(),
			);
		}

		if ( is_string( $attr ) ) {
			$slug = is_string( $key ) ? str_replace( 'attribute_', '', $key ) : '';
			$name = $slug && function_exists( 'wc_attribute_label' )
				? wc_attribute_label( $slug )
				: ( is_string( $key ) ? (string) $key : '' );
			return array(
				'id'        => 0,
				'name'      => $name,
				'position'  => 0,
				'visible'   => true,
				'variation' => true,
				'options'   => array_map( 'trim', explode( ',', $attr ) ),
			);
		}

		if ( is_object( $attr ) && method_exists( $attr, 'get_id' ) ) {
			return array(
				'id'        => (int) $attr->get_id(),
				'name'      => $attr->get_name(),
				'position'  => (int) $attr->get_position(),
				'visible'   => (bool) $attr->get_visible(),
				'variation' => (bool) $attr->get_variation(),
				'options'   => $attr->get_options(),
			);
		}

		return null;
	}

		public static function product_payload( $product ) {
		$type         = $product->get_type();
		$parent_id    = (int) $product->get_parent_id();
		$description  = $product->get_description();
		$short_desc   = $product->get_short_description();
		$stock_status = $product->get_stock_status();

		// Attributes: the named options a variable product defines (parent) and
		// the concrete selections a variation picks (child). Standard shapes
		// from WooCommerce's own REST API, which the app's TS types mirror.
		$attributes = array();
		foreach ( $product->get_attributes() as $attr_key => $attr ) {
			$entry = self::rest_attribute_from_raw( $attr_key, $attr );
			if ( null !== $entry ) {
				$attributes[] = $entry;
			}
		}

		// Categories: a flat array of {id, name, slug} triples. A variation
		// carries no product_cat of its own — WooCommerce files the taxonomy
		// on the parent — so a variation reads its parent's terms. Without
		// this, every variation arrived with an empty array and the app's
		// «دسته‌بندی» column and taxonomy mirror showed parents sorted into
		// categories and all of their children in none.
		$term_post_id = $product->get_id();
		if ( 'variation' === $type && $parent_id ) {
			$term_post_id = $parent_id;
		}
		$categories = array();
		foreach ( wp_get_post_terms( $term_post_id, 'product_cat' ) as $term ) {
			$categories[] = array(
				'id'   => $term->term_id,
				'name' => $term->name,
				'slug' => $term->slug,
			);
		}

		// Tags, so the app's taxonomy mirror is not half a tree — read from
		// the parent for a variation, for the same reason as the categories.
		$tags = array();
		foreach ( wp_get_post_terms( $term_post_id, 'product_tag' ) as $term ) {
			$tags[] = array(
				'id'   => $term->term_id,
				'name' => $term->name,
				'slug' => $term->slug,
			);
		}

			$all_terms = self::product_terms_payload( $term_post_id );

			// Images: the main image plus gallery, each as {id, src, alt}.
			$images   = array();
		$image_id = $product->get_image_id();
		if ( $image_id ) {
			$src      = self::source_media_url( wp_get_attachment_url( $image_id ) );
			$alt      = get_post_meta( $image_id, '_wp_attachment_image_alt', true );
			$images[] = array( 'id' => $image_id, 'src' => $src ? $src : '', 'alt' => $alt ? $alt : '', 'position' => 0 );
		}
		foreach ( $product->get_gallery_image_ids() as $idx => $gallery_id ) {
			$src    = self::source_media_url( wp_get_attachment_url( $gallery_id ) );
			$alt    = get_post_meta( $gallery_id, '_wp_attachment_image_alt', true );
			$images[] = array( 'id' => $gallery_id, 'src' => $src ? $src : '', 'alt' => $alt ? $alt : '', 'position' => $idx + 1 );
		}

		// Variation-specific fields, only present when $type === 'variation'.
		$variation_attributes = array();
		if ( 'variation' === $type ) {
			foreach ( $product->get_variation_attributes() as $key => $value ) {
				$variation_attributes[] = array(
					'name'   => wc_attribute_label( str_replace( 'attribute_', '', $key ) ),
					// An empty value means "any of them" in WooCommerce's own
					// UI; sending it as a blank attribute would make the app
					// name a variation «تی‌شرت • رنگ: ».
					'option' => '' === $value ? __( 'هر کدام', 'pos-accounting-connector' ) : $value,
				);
			}
		}

		$payload = array(
			'id'               => $product->get_id(),
			'meta_data'        => array( array( 'key' => '_bizamiz_publication_id', 'value' => $product->get_meta( '_bizamiz_publication_id', true ) ) ),
			'type'             => $type,
			'name'             => $product->get_name(),
			'sku'              => $product->get_sku(),
			'price'            => (string) $product->get_price(),
			'regular_price'    => (string) $product->get_regular_price(),
			'sale_price'       => (string) $product->get_sale_price(),
			'stock_quantity'   => $product->get_stock_quantity(),
			'manage_stock'     => (bool) $product->get_manage_stock(),
			'stock_status'     => $stock_status,
			'status'           => $product->get_status(),
			'description'      => $description,
			'short_description' => $short_desc,
			'permalink'        => get_permalink( $product->get_id() ),
			'menu_order'       => (int) $product->get_menu_order(),
			'date_modified'    => $product->get_date_modified() ? $product->get_date_modified()->date( DATE_ATOM ) : null,
			'attributes'       => $attributes,
				'categories'       => $categories,
				'tags'             => $tags,
				'terms'            => $all_terms,
				'images'           => $images,
		);

		if ( ! empty( pos_connector_settings()['on_demand_product_body'] ) ) {
			unset( $payload['description'], $payload['short_description'] );
			$payload['description_digest'] = hash( 'sha256', wp_json_encode( array( $description, $short_desc ) ) );
		}

		if ( $parent_id ) {
			$payload['parent_id'] = $parent_id;
		}

		if ( 'variation' === $type && ! empty( $variation_attributes ) ) {
			$payload['variation_attributes'] = $variation_attributes;
		}

		// A variable product's children, as ids. The app uses them only to
		// know how many variations to expect — the children themselves arrive
		// as their own events.
		if ( 'variable' === $type ) {
			$payload['variation_ids'] = array_map( 'intval', $product->get_children() );
		}

		return $payload;
	}

	public static function customer_payload( $customer ) {
		$date_modified = $customer->get_date_modified();
		$user           = get_userdata( $customer->get_id() );
		$roles          = $user ? (array) $user->roles : array();
		$role           = in_array( 'customer', $roles, true ) ? 'customer' : ( in_array( 'subscriber', $roles, true ) ? 'subscriber' : ( ! empty( $roles ) ? (string) reset( $roles ) : '' ) );
		$order_count    = max( 0, (int) get_user_meta( $customer->get_id(), '_order_count', true ) );
		$is_paying      = method_exists( $customer, 'get_is_paying_customer' )
			? (bool) $customer->get_is_paying_customer()
			: $order_count > 0;

		return array(
			'id'                 => $customer->get_id(),
			'date_modified'      => $date_modified ? $date_modified->date( 'c' ) : null,
			'email'              => $customer->get_email(),
			'first_name'         => $customer->get_first_name(),
			'last_name'          => $customer->get_last_name(),
			'role'               => $role,
			'orders_count'        => $order_count,
			'is_paying_customer' => $is_paying,
			'billing'            => array(
				'first_name' => $customer->get_billing_first_name(),
				'last_name'  => $customer->get_billing_last_name(),
				'phone'     => $customer->get_billing_phone(),
				'address_1' => $customer->get_billing_address_1(),
				'city'      => $customer->get_billing_city(),
			),
		);
	}

	// -----------------------------------------------------------------------
	// The scheduled runs
	// -----------------------------------------------------------------------

	/**
	 * The fast lane: say hello, push what is queued, pull and apply what is
	 * waiting.
	 *
	 * Ordered that way deliberately. The handshake refreshes the settings the
	 * push then honours; pushing before pulling means a stock level the app
	 * computes is computed from sales it already knows about, rather than from
	 * a picture one cycle out of date.
	 *
	 * Since 1.3.0 both pushes run in a loop under a wall-clock budget, and a
	 * short second push runs *after* the pull: an export job the pull just
	 * applied has filled the queue with the entire catalogue, and making that
	 * wait for the next tick is what turned a five-minute initial sync into a
	 * day-long drip.
	 */
	private static function record_server_paused() {
		$now = current_time( 'mysql', true );
		// A paused connection moved nothing, so it must not move the verified
		// timestamp either (#1206 P0-2): `wp pos-connector doctor` and the app
		// would otherwise read a paused store as a freshly synced one.
		pos_connector_update_settings(
			array(
				'last_run_completed_at' => $now,
				'last_cycle_verdict'    => POS_Connector_Health::PHASE_PAUSED,
				'last_cycle_phases'     => array( POS_Connector_Health::phase( 'run', POS_Connector_Health::PHASE_PAUSED, 0 ) ),
				'last_error'            => __( 'همگام‌سازی از سمت پنل متوقف شده است', 'pos-accounting-connector' ),
				'last_run_stats'        => array( 'paused' => true, 'at' => $now ),
			)
		);
		POS_Connector_Log::info( 'paused', 'همگام‌سازی از سمت پنل متوقف شده است' );
	}

	/**
	 * Handshake with the app and decide whether data may move.
	 *
	 * Returns `array( 'state' => true|'paused'|false, 'client' => ?, 'handshake' => ? )`.
	 * The client and handshake ride along on `true` so the caller can hand them
	 * to `run()` instead of paying for a second handshake in the same event.
	 */
	private static function gate() {
		$client = POS_Connector_Client::from_settings();
		if ( ! $client ) {
			POS_Connector_Log::error( 'handshake', 'not_configured' );
			return array( 'state' => false );
		}
		$handshake = self::handshake( $client );
		if ( ! $handshake['ok'] ) {
			pos_connector_update_settings( array( 'last_error' => POS_Connector_Client::explain( $handshake['error'] ) ) );
			POS_Connector_Log::error( 'handshake', $handshake['error'] );
			return array( 'state' => false );
		}
		if ( isset( $handshake['data']['serverStatus'] ) && 'paused' === $handshake['data']['serverStatus'] ) {
			self::record_server_paused();
			return array( 'state' => 'paused' );
		}
		return array( 'state' => true, 'client' => $client, 'handshake' => $handshake );
	}

	/**
	 * Freshly ask the app whether data movement is allowed. Used by the scheduled
	 * backfills and manual export jobs before they read a large local data set
	 * into the plugin queue; handshake/ping/health still works while paused.
	 */
	public static function server_allows_data_movement() {
		$gate = self::gate();
		return $gate['state'];
	}

	/**
	 * The fast lane. `$gate` is the answer of a handshake this same event has
	 * already made (see `gate()`); without it the run makes its own.
	 *
	 * Serialised with a short lock: `wp pos-connector sync` and `wp cron event
	 * run --due-now` are both documented ways to drive the plugin, and two runs
	 * at once would lease and apply the same jobs twice.
	 *
	 * Returns the run's phase results and its `verdict` (#1206 P0); `pushed`
	 * and `applied` stay for the callers that only print them.
	 */
	public static function run( $gate = null ) {
		$settings = pos_connector_settings();
		if ( empty( $settings['enabled'] ) ) {
			return;
		}

		if ( ! POS_Connector_Client::from_settings() ) {
			POS_Connector_Log::error( 'run', 'not_configured' );
			return;
		}

		// One line per invocation, whatever the outcome (#1206 P0): a run that
		// dies before it can record a verdict is exactly the case the owner is
		// trying to diagnose, and it must leave a trace too.
		$invocation = POS_Connector_Invocation_Log::start( array( 'trigger' => is_array( $gate ) ? 'cron' : 'sync' ) );

		$store = new POS_Connector_Option_Lock_Store();
		$token = POS_Connector_Lock::acquire( 'run', POS_Connector_Health::RUN_LOCK_TTL_SECONDS, time(), $store );
		if ( false === $token ) {
			POS_Connector_Log::info( 'run', 'run_locked' );
			$locked = array( 'locked' => true, 'pushed' => 0, 'applied' => 0, 'verdict' => POS_Connector_Health::PHASE_SKIPPED, 'phases' => array() );
			POS_Connector_Invocation_Log::finish( $invocation, $locked );
			return $locked;
		}
		try {
			$stats = self::run_locked( $settings, is_array( $gate ) ? $gate : null );
		} catch ( \Throwable $error ) {
			POS_Connector_Invocation_Log::finish(
				$invocation,
				array( 'verdict' => POS_Connector_Health::PHASE_FAILED, 'errors' => array( 'exception:' . $error->getMessage() ) )
			);
			throw $error;
		} finally {
			POS_Connector_Lock::release( 'run', $token, $store );
		}

		if ( null === $stats ) {
			// The gate refused (token revoked, host unreachable): no phase ran,
			// so no verdict was recorded — which is a failure of the pipeline and
			// must not be logged as an idle tick.
			POS_Connector_Invocation_Log::finish(
				$invocation,
				array( 'verdict' => POS_Connector_Health::PHASE_FAILED, 'errors' => array( 'gate_not_ok' ) )
			);
			return null;
		}

		POS_Connector_Invocation_Log::finish( $invocation, $stats );
		return $stats;
	}

	/**
	 * One fast-lane cycle.
	 *
	 * Three facts, kept apart on purpose (#1206):
	 *
	 *   - **the scheduler started** — `last_run_at`, written before anything
	 *     can fail, because a run that dies mid-flight still proves the cron
	 *     fires;
	 *   - **the cycle completed** — `last_run_completed_at` plus the structured
	 *     phases, success or not;
	 *   - **the cycle was verified** — `last_sync_ok_at`, written only when no
	 *     phase failed or half-applied. It used to be written unconditionally,
	 *     so a dead link and an idle queue were both «همگام‌سازی موفق».
	 */
	private static function run_locked( array $settings, $gate ) {
		$now   = time();
		$prior = POS_Connector_Health::cron_state( $settings, $now );
		// Recorded before anything can fail: «کرون اجرا می‌شود» and «همگام‌سازی
		// موفق بود» are different facts, and the first is the one the stale
		// check watches. The gap this run ends becomes a *historical* incident
		// with a resolution time — never the reported current state (#1206 P0-3).
		pos_connector_update_settings(
			array_merge(
				array( 'last_run_at' => current_time( 'mysql', true ) ),
				POS_Connector_Health::note_attempt( $settings, $prior, $now )
			)
		);
		// `$settings` is re-read so the incident this run may have just opened
		// is visible to `note_cycle()` below: a run that ends a silence and
		// completes cleanly is also the run that resolves it.
		$settings = pos_connector_settings();
		// A pending catalogue/customer export whose continuation was lost
		// (cron option rebuilt, event fired while paused) is put back.
		self::schedule_pending_product_exports();
		self::schedule_pending_content_export();
		self::schedule_pending_media_snapshot();

		if ( null === $gate || true !== $gate['state'] ) {
			$gate = self::gate();
			if ( true !== $gate['state'] ) {
				return 'paused' === $gate['state'] ? array( 'paused' => true, 'pushed' => 0, 'applied' => 0, 'verdict' => POS_Connector_Health::PHASE_PAUSED, 'phases' => array() ) : null;
			}
		}
		$client = $gate['client'];

		$started  = microtime( true );
		$first    = self::push_queue_until( $client, $started );
		$phases   = array( $first );
		$queue_counts = POS_Connector_Queue::counts();
		if ( ( (int) $queue_counts['pending'] + (int) $queue_counts['failed'] ) > 0 ) {
			// Deliver durable inbound events before accepting absolute stock
			// writes. Recorded as `skipped`, so the cycle cannot claim to have
			// verified the pull (#1206 P0).
			$phases[] = POS_Connector_Health::phase( 'pull', POS_Connector_Health::PHASE_SKIPPED, 0, array( 'applied' => 0, 'jobs' => 0 ), 'local_queue_not_drained' );
			$applied  = 0;
		} else {
			$pull     = self::pull_jobs( $client );
			$phases[] = $pull;
			$applied  = (int) $pull['counts']['applied'];
		}
		// Whatever budget is left ships the events a just-applied export job
		// queued, so «همگام‌سازی محصولات» starts producing rows in the same
		// run the plugin accepted the job.
		$second   = self::push_queue_until( $client, $started );
		$phases[] = $second;
		$pushed   = (int) $first['counts']['sent'] + (int) $second['counts']['sent'];

		$verdict   = POS_Connector_Health::cycle_verdict( $phases );
		$completed = current_time( 'mysql', true );
		$stats     = array(
			'at'      => $completed,
			'pushed'  => $pushed,
			'applied' => $applied,
			'verdict' => $verdict['status'],
			'phases'  => $phases,
		);

		$changes = array(
			'last_run_completed_at' => $completed,
			'last_run_stats'        => $stats,
			'last_cycle_verdict'    => $verdict['status'],
			'last_cycle_phases'     => $phases,
			// A failed cycle must not leave the previous cycle's empty error
			// standing as if nothing had gone wrong.
			'last_error'            => $verdict['verified'] ? '' : self::cycle_error_message( $verdict ),
		);
		if ( $verdict['verified'] ) {
			$changes['last_sync_ok_at'] = $completed;
		}
		if ( $verdict['dataMoved'] > 0 ) {
			$changes['last_data_applied_at'] = $completed;
		}
		if ( $verdict['verified'] ) {
			$changes = array_merge( $changes, POS_Connector_Health::note_cycle( $settings, $verdict, $completed ) );
		} elseif ( ! empty( $settings['last_cycle_verdict'] ) && $verdict['status'] !== $settings['last_cycle_verdict'] ) {
			POS_Connector_Log::error( 'run', 'cycle_' . $verdict['status'] );
		}
		pos_connector_update_settings( $changes );
		// Retention is about housekeeping, not about the verdict: a connector
		// that has been failing for a week must not also grow its tables.
		POS_Connector_Queue::prune();
		POS_Connector_Log::prune();

		return $stats;
	}

	/** A short, secret-free line for the «نیاز به توجه» box; the phases hold the detail. */
	private static function cycle_error_message( array $verdict ) {
		$errors = implode( ', ', $verdict['errors'] );
		return '' === $errors
			? __( 'دورهٔ همگام‌سازی کامل نشد؛ گزارش رویدادها را ببینید.', 'pos-accounting-connector' )
			: sprintf(
				/* translators: %s: one or more sanitized phase errors */
				__( 'دورهٔ همگام‌سازی کامل نشد (%1$s). وضعیت را در «عیب‌یابی» ببینید.', 'pos-accounting-connector' ),
				$errors
			);
	}

	/**
	 * Push batches until the queue is empty, no batch makes progress, or the
	 * run's time budget runs out; report the rounds as one structured phase.
	 *
	 * A batch that delivered *some* rows (the app rejects events one by one,
	 * not wholesale) keeps the loop going: those are the backlog minutes of a
	 * first sync. A batch that moved nothing stops it — an empty queue and an
	 * unreachable app are answered by the phase's own status now, instead of
	 * both being `0`.
	 *
	 * @return array{phase:string,status:string,durationMs:int,counts:array<string,int>,error:string}
	 */
	private static function push_queue_until( POS_Connector_Client $client, $started_at ) {
		$rank   = array(
			POS_Connector_Health::PHASE_EMPTY   => 0,
			POS_Connector_Health::PHASE_OK      => 1,
			POS_Connector_Health::PHASE_SKIPPED => 1,
			POS_Connector_Health::PHASE_PARTIAL => 2,
			POS_Connector_Health::PHASE_FAILED  => 3,
		);
		$status = POS_Connector_Health::PHASE_EMPTY;
		$total  = 0;
		$failed = 0;
		$rounds = 0;
		$payload_bytes = 0;
		$stored_bytes = 0;
		$error  = '';
		do {
			$phase   = self::push_queue( $client );
			++$rounds;
			$payload_bytes += (int) ( $phase['counts']['payloadBytes'] ?? 0 );
			$stored_bytes += (int) ( $phase['counts']['storedBytes'] ?? 0 );
			$total  += (int) $phase['counts']['sent'];
			$failed += (int) $phase['counts']['failed'];
			if ( ( $rank[ $phase['status'] ] ?? 0 ) > $rank[ $status ] ) {
				$status = $phase['status'];
			}
			if ( '' === $error && '' !== $phase['error'] ) {
				$error = $phase['error'];
			}
			$sent = (int) $phase['counts']['sent'];
		} while (
			$sent > 0
			&& POS_Connector_Health::PHASE_FAILED !== $phase['status']
			&& ( microtime( true ) - $started_at ) < self::PUSH_TIME_BUDGET_SECONDS
		);
		return POS_Connector_Health::phase(
			'push',
			$status,
			( microtime( true ) - $started_at ) * 1000,
			array( 'sent' => $total, 'failed' => $failed, 'rounds' => $rounds, 'payloadBytes' => $payload_bytes, 'storedBytes' => $stored_bytes ),
			$error
		);
	}

	/**
	 * The catalogue sweep: start (or join) the catalogue export. It reads a
	 * bounded slice now and continues from its saved place in later cron
	 * events; the fast lane ships what it queues.
	 */
	public static function run_resync_products( $force = false ) {
		$settings = pos_connector_settings();
		if ( empty( $settings['enabled'] ) || empty( $settings['sync_products'] ) ) {
			return array( 'queued' => 0, 'processing' => false, 'refused' => 'products_disabled' );
		}
		$gate = self::gate();
		if ( true !== $gate['state'] ) {
			return array(
				'queued'     => 0,
				'processing' => false,
				'refused'    => 'paused' === $gate['state'] ? 'paused_by_app' : 'gate_not_ok',
			);
		}
		$settings = pos_connector_settings();
		if ( empty( $settings['sync_products'] ) ) {
			return array( 'queued' => 0, 'processing' => false, 'refused' => 'products_disabled' );
		}
		$queued = self::export_products( null, false, $force );
		pos_connector_update_settings( array( 'last_products_sweep_at' => current_time( 'mysql', true ) ) );
		return array(
			'queued'     => (int) $queued,
			'processing' => ! empty( self::pending_product_exports() ),
			'refused'    => '',
		);
	}

	/**
	 * The order sweep: queue every order changed in the lookback window.
	 *
	 * This is the backstop that makes a missed hook survivable. A sale that
	 * never fired `woocommerce_new_order` — a plugin conflict, a fatal during
	 * checkout, an order created by an importer — is invisible until something
	 * goes looking for it, and this is the something.
	 */
	public static function run_resync_orders() {
		$settings = pos_connector_settings();
		if ( empty( $settings['enabled'] ) || empty( $settings['sync_orders'] ) ) {
			return null;
		}
		$gate = self::gate();
		if ( true !== $gate['state'] ) {
			return null;
		}
		$settings = pos_connector_settings();
		if ( empty( $settings['sync_orders'] ) ) {
			return null;
		}
		self::export_orders( (int) $settings['resync_orders_days'] );
		pos_connector_update_settings( array( 'last_orders_sweep_at' => current_time( 'mysql', true ) ) );
		return self::run( $gate );
	}

	/**
	 * `wc_get_order_statuses()` as `[{ slug, label }]`, with WooCommerce's `wc-`
	 * prefix stripped.
	 *
	 * This is the only truthful source of a status's display name: the
	 * dashboard cannot guess one from a slug, and a custom status registered by
	 * another plugin has no name anywhere else. Guarded by `function_exists`
	 * because the plugin also loads on a site where WooCommerce is missing or
	 * being updated — there the registry is simply empty and the dashboard falls
	 * back to its canonical labels plus a clearly marked raw slug.
	 */
	private static function order_status_registry() {
		if ( ! function_exists( 'wc_get_order_statuses' ) ) {
			return array();
		}
		$statuses = wc_get_order_statuses();
		if ( ! is_array( $statuses ) ) {
			return array();
		}
		$out = array();
		foreach ( $statuses as $key => $label ) {
			$slug = strtolower( trim( (string) preg_replace( '/^wc-/', '', (string) $key ) ) );
			$label = trim( wp_strip_all_tags( (string) $label ) );
			if ( '' === $slug || '' === $label || ! preg_match( '/^[a-z0-9][a-z0-9_-]{0,39}$/', $slug ) ) {
				continue;
			}
			$out[] = array(
				'slug'  => $slug,
				'label' => mb_substr( $label, 0, 80 ),
			);
			if ( count( $out ) >= 60 ) {
				break;
			}
		}
		return $out;
	}

	/**
	 * Introduce this site and take back the connection's current settings.
	 *
	 * The sync toggles live in the accounting dashboard, so this is how a
	 * change made there reaches WordPress — nobody has to configure the same
	 * switch twice, and the two sides cannot disagree about what is being
	 * synced.
	 */
	private static function capabilities() {
		return array(
			'mediaTrash' => defined( 'MEDIA_TRASH' ) && MEDIA_TRASH && defined( 'EMPTY_TRASH_DAYS' ) && EMPTY_TRASH_DAYS > 0,
			// Issue #1215: the store's own order-status registry, so the
			// dashboard can show the name the owner gave a status («ارسال شد»)
			// instead of a slug, and can offer every status this store accepts —
			// including one it has not used on an order yet.
			'orderStatuses' => self::order_status_registry(),
			// Issue #1215: this build understands `date_gmt` on a `post_upsert`,
			// so the app may schedule a post through it.
			'postSchedule' => true,
			// Issue #1215: this build accepts `categories`/`tags` on a
			// `post_upsert` and reports the site's own post terms, so the editor
			// offers the real list instead of free text.
			'contentTaxonomies' => true,
			'postCategories'    => self::post_terms_payload( 'category' ),
			'postTags'          => self::post_terms_payload( 'post_tag' ),
			// Issue #1215 P2-5: this build applies `featured_media` on a
			// `post_upsert` through `set_post_thumbnail`. Without the flag the
			// app refuses to queue the field instead of saving a post without
			// the image the editor showed.
			'featuredMedia'     => true,
			// Issue #1076: this build can answer a paged request about its own
			// queue (`localQueuePage` in telemetry). Without this flag the app
			// keeps the aggregate strip and never waits for a page.
			'localQueuePaging'  => true,
			'eventTypes' => array(
				'order.created',
				'order.updated',
				'refund.created',
				'product.updated',
				'customer.updated',
				'customer.deleted',
				'content.updated',
				'content.deleted',
				'catalogue.taxonomy_terms',
				'catalogue.sync_completed',
				'orders.sync_completed',
				'customers.sync_completed',
				'content.sync_completed',
				'content.media_snapshot_completed',
			),
			'jobTypes'   => array(
				'stock',
				'price',
				'product_update',
				'product_publish',
				'catalogue_product_review',
				'order_status',
				'refund_create',
				'catalogue_export',
				'customer_export',
				'orders_export',
				'content_export',
				'post_upsert',
				'post_body_read',
				'media_create',
				'media_update',
				// Issue #939: re-send only the taxonomy tree.
				'taxonomy_export',
				'taxonomy_ensure',
				// #1206 P0: the app only offers «تست کرون» to a plugin that can run
				// this, because an older plugin throws plugin_version_unsupported.
				'cron_probe',
			),
		);
	}

		private static function telemetry() {
			$settings = pos_connector_settings();
			$counts   = POS_Connector_Queue::counts();
			// #1206 P0-3: graded NOW, from the `last_run_at` this run has just
			// refreshed — not from the previous run's staleness. Advertising a
			// silence that this very run ended made a recovered store show
			// «زمان‌بند مدتی اجرا نشده بود» until some later report. The gap is
			// still reported, as history: `previousOutageAt` + `recoveredAt`.
			$cron     = POS_Connector_Health::cron_state( $settings, time() );
			$next_fast = wp_next_scheduled( POS_CONNECTOR_CRON_HOOK );
			return array(
				'pluginVersion'       => POS_CONNECTOR_VERSION,
				'siteUrl'             => home_url(),
				'wordpressVersion'    => get_bloginfo( 'version' ),
				'woocommerceVersion'  => defined( 'WC_VERSION' ) ? WC_VERSION : null,
				'phpVersion'          => PHP_VERSION,
				// `lastSuccessfulRun` keeps its 1.x name; it is now the last
				// VERIFIED cycle — every phase succeeded or was verified empty,
				// never a button press and never a failed push (#1206 P0-2).
				'lastSuccessfulRun'   => $settings['last_sync_ok_at'],
				'lastVerifiedCycleAt' => $settings['last_sync_ok_at'],
				// When the fast lane last started, and when it last finished —
				// the second is what tells a slow cycle from a dead scheduler.
				'lastRunAt'                => $settings['last_run_at'],
				'fastHandlerLastStartedAt' => $settings['last_run_at'],
				'fastHandlerLastCompletedAt' => $settings['last_run_completed_at'],
				// Last cycle that actually moved data, distinct from a verified
				// empty round trip.
				'lastActualDataAppliedAt'  => $settings['last_data_applied_at'],
				'lastPingOkAt'             => $settings['last_ping_ok_at'],
				// Current scheduler state and why; `stale`/`cronGapSeconds` stay
				// for older apps, now measured from the same fresh reference.
				'currentCronState'         => $cron['state'],
				'cronStateReason'          => $cron['reason'],
				'cronStale'                => $cron['stale'],
				'cronGapSeconds'           => $cron['age'],
				'cronMissedIntervals'      => $cron['missedIntervals'],
				'fastIntervalSeconds'      => POS_Connector_Health::FAST_INTERVAL_SECONDS,
				// The plugin's own thresholds, so the app grades with the numbers
				// this build actually uses instead of assuming old ones.
				'cronDelayedAfterSeconds'  => POS_Connector_Health::delayed_after_seconds(),
				'cronCriticalAfterSeconds' => POS_Connector_Health::CRITICAL_AFTER_SECONDS,
				// The previous interruption and its resolution: history, never
				// the live warning.
				'previousOutageAt'         => $settings['incident_at'],
				'previousOutageSeconds'    => (int) $settings['incident_gap_seconds'],
				'previousOutageState'      => $settings['incident_previous_state'],
				'previousOutageOpen'       => ! empty( $settings['incident_open'] ),
				'recoveredAt'              => $settings['incident_recovered_at'],
				// The last cron probe (#1206 P0): the app grades queued → executed
				// → reported itself, and stamps when the report actually arrived.
				'cronProbe'                => self::cron_probe_telemetry( $settings ),
				// What the last cycle's phases actually reported (#1206 P0-2).
				'lastCycleVerdict'         => $settings['last_cycle_verdict'],
				'lastCyclePhases'          => array_values( (array) $settings['last_cycle_phases'] ),
				'nextDueAt'                => $next_fast ? gmdate( 'c', (int) $next_fast ) : null,
				'systemCron'          => pos_connector_uses_system_cron(),
				'productExportsInProgress' => count( self::pending_product_exports() ),
				'lastLocalError'      => $settings['last_error'],
				'localQueuePending'   => (int) $counts['pending'],
				'localQueueDeferred'  => (int) POS_Connector_Queue::deferred_count(),
				'localQueueFailed'    => (int) $counts['failed'],
				// Per-event problem list (issue #942, F12): which events are stuck and why.
				'localQueueRecent'    => POS_Connector_Queue::recent_problems( 10 ),
				// Issue #1076: the page the app asked for last time, answered
				// once and then cleared. Null when nothing was requested, so
				// the field never turns into a repeated full walk.
				'localQueuePage'      => self::local_queue_page_answer(),
				// Measured enqueue → app-accepted percentiles over recent sent
				// rows (#1206 P1): the app grades the p95 ≤ 3-minute target
				// from these samples, never from the configured cadence.
				// Null until the first delivery — "no data" is its own fact.
				'deliveryLatency'     => POS_Connector_Queue::delivery_latency(),
				'lastProductsSweep'   => $settings['last_products_sweep_at'],
				'lastOrdersSweep'     => $settings['last_orders_sweep_at'],
				'lastCustomersSweep'  => $settings['last_customers_sweep_at'],
				'lastContentSweep'    => $settings['last_content_sweep_at'],
				'nextCron'            => array(
					'fast'      => wp_next_scheduled( POS_CONNECTOR_CRON_HOOK ),
					'orders'    => wp_next_scheduled( POS_CONNECTOR_CRON_RESYNC_ORDERS ),
					'catalogue' => wp_next_scheduled( POS_CONNECTOR_CRON_RESYNC_PRODUCTS ),
					'customers' => wp_next_scheduled( POS_CONNECTOR_CRON_RESYNC_CUSTOMERS ),
					'content'   => wp_next_scheduled( POS_CONNECTOR_CRON_RESYNC_CONTENT ),
				),
				'schedules'          => array(
					'orders'    => $settings['resync_orders_schedule'],
					'catalogue' => $settings['resync_products_schedule'],
					'lookback'  => (int) $settings['resync_orders_days'],
				),
			);
		}

		/**
		 * The probe as telemetry: ids and timestamps only, never a payload.
		 *
		 * @param array $settings pos_connector_settings().
		 * @return array|null Null when no probe has ever been run, so the app can
		 *                    tell "never tested" from "tested and queued".
		 */
		private static function cron_probe_telemetry( array $settings ) {
			$probe = isset( $settings['cron_probe'] ) && is_array( $settings['cron_probe'] ) ? $settings['cron_probe'] : array();
			if ( empty( $probe['id'] ) ) {
				return null;
			}
			return array(
				'id'          => (string) $probe['id'],
				'origin'      => isset( $probe['origin'] ) ? (string) $probe['origin'] : 'admin',
				'queuedAt'    => isset( $probe['queued_at'] ) ? (string) $probe['queued_at'] : '',
				'executedAt'  => isset( $probe['executed_at'] ) ? (string) $probe['executed_at'] : '',
				'reportedAt'  => isset( $probe['reported_at'] ) ? (string) $probe['reported_at'] : '',
				'error'       => isset( $probe['error'] ) ? substr( (string) $probe['error'], 0, 120 ) : '',
			);
		}

		/**
		 * Issue #1076 — answer the app's one pending page request, and clear it.
		 *
		 * Runs inside `telemetry()`, so it is read once and reported once: the
		 * app stores the answer and the screen shows it until the next request.
		 * A request with no matching rows still answers (an empty page is a
		 * fact), and `next` is the cursor the screen sends back for more.
		 *
		 * @return array|null Null when nothing is pending.
		 */
		private static function local_queue_page_answer() {
			$settings = pos_connector_settings();
			$request  = isset( $settings['local_queue_page_request'] ) && is_array( $settings['local_queue_page_request'] )
				? $settings['local_queue_page_request']
				: array();
			if ( ! isset( $request['after'], $request['limit'] ) ) {
				return null;
			}
			$after = max( 0, (int) $request['after'] );
			$limit = max( 1, min( 25, (int) $request['limit'] ) );
			// Cleared first: a fatal in the query must not leave the plugin
			// sending the same page on every run forever.
			pos_connector_update_settings( array( 'local_queue_page_request' => array() ) );
			$page = POS_Connector_Queue::page( $after, $limit );
			return array(
				'after'      => $after,
				'limit'      => $limit,
				'rows'       => $page['rows'],
				'next'       => $page['next'],
				'answeredAt' => gmdate( 'c' ),
			);
		}

		public static function handshake( POS_Connector_Client $client ) {
			$response = $client->post(
				'/api/integrations/wordpress/handshake',
				array(
					'siteUrl'         => home_url(),
					'pluginVersion'   => POS_CONNECTOR_VERSION,
					// Protocol 3: lease-token acks + the `skipped` ack (issue #942).
				// The app only issues lease tokens to plugins advertising ≥ 3,
				// so an older app keeps its legacy ack path untouched.
				'protocolVersion' => 3,
					'capabilities'    => self::capabilities(),
					'telemetry'       => self::telemetry(),
				)
			);
		if ( ! $response['ok'] ) {
			return $response;
		}

		// Issue #1076: the app hands over one page request in this response.
		// Store it; `telemetry()` answers it on the next run, which is the same
		// lane the plugin already uses — no extra endpoint, no extra cron.
		$page_request = isset( $response['data']['localQueuePageRequest'] ) && is_array( $response['data']['localQueuePageRequest'] )
			? $response['data']['localQueuePageRequest']
			: array();
		if ( isset( $page_request['after'], $page_request['limit'] ) ) {
			pos_connector_update_settings(
				array(
					'local_queue_page_request' => array(
						'after' => max( 0, (int) $page_request['after'] ),
						'limit' => max( 1, min( 25, (int) $page_request['limit'] ) ),
					),
				)
			);
		}

		$connection = isset( $response['data']['connection'] ) ? $response['data']['connection'] : array();
		if ( $connection ) {
			pos_connector_update_settings(
				array(
					'sync_orders'    => ! empty( $connection['syncOrders'] ),
					'sync_products'  => ! empty( $connection['syncProducts'] ),
					'sync_customers' => ! empty( $connection['syncCustomers'] ),
					'on_demand_post_body' => ! empty( $response['data']['protocol']['onDemandPostBody'] ),
					'on_demand_product_body' => ! empty( $response['data']['protocol']['onDemandProductBody'] ),
					'apply_stock'    => ! empty( $connection['pushStock'] ),
					'apply_prices'   => ! empty( $connection['pushPrices'] ),
				)
			);
		}
		return $response;
	}

	/**
	 * Send queued events in batches, marking each row by what the app said
	 * about it.
	 *
	 * Returns a structured phase result (#1206 P0), not a bare count: `0`
	 * used to mean both «صف خالی بود» and «سامانه پاسخ نداد», which is how a
	 * failed push could be recorded as a successful sync cycle.
	 *
	 * @return array{phase:string,status:string,durationMs:int,counts:array<string,int>,error:string}
	 */
	public static function push_queue( POS_Connector_Client $client ) {
		$started = microtime( true );
		$rows    = POS_Connector_Queue::due( self::PUSH_BATCH_ROWS );
		if ( empty( $rows ) ) {
			// Explicitly verified empty: the queue was read and had nothing
			// due. That is a healthy phase, but a distinct one from «sent».
			return POS_Connector_Health::phase( 'push', POS_Connector_Health::PHASE_EMPTY, ( microtime( true ) - $started ) * 1000, array( 'sent' => 0, 'failed' => 0, 'batched' => 0 ) );
		}

		$events = array();
		$by_id  = array();
		$bytes  = 0;
		$stored_bytes = 0;
		$decode_failures = 0;
		foreach ( $rows as $row ) {
			// The app refuses a body over 2 MB outright (413 payload_too_large),
			// and it refuses the *whole* batch — so a fixed count of 50 rows was
			// only safe while payloads were small. A page's raw HTML or a long
			// product description makes fifty of them megabytes, and because
			// `due()` is ordered by id the same oversized batch was rebuilt on
			// every run, failed identically, and blocked every event behind it.
			// Fill the batch by size instead, always sending at least one row so
			// a single oversized event is reported against itself (and backs off)
			// rather than jamming the queue behind it.
			$json = POS_Connector_Queue::unpack_payload( (string) $row['payload'] );
			if ( false === $json ) {
				if ( POS_Connector_Queue::seal_for_delivery( $row ) ) {
					POS_Connector_Queue::mark_failed( (int) $row['id'], 'queue_payload_decode_failed' );
					++$decode_failures;
				}
				continue;
			}
			$size = strlen( $json ) + 128;
			if ( $events && $bytes + $size > self::PUSH_BATCH_BYTES ) {
				break;
			}
			if ( ! POS_Connector_Queue::seal_for_delivery( $row ) ) {
				continue;
			}
			$bytes   += $size;
			$stored_bytes += strlen( (string) $row['payload'] );
			$events[] = array(
				'topic'      => $row['topic'],
				'deliveryId' => $row['delivery_id'],
				'payload'    => json_decode( $json, true ),
			);
			$by_id[ $row['delivery_id'] ] = (int) $row['id'];
		}

		if ( ! $events ) {
			$status = $decode_failures > 0 ? POS_Connector_Health::PHASE_FAILED : POS_Connector_Health::PHASE_EMPTY;
			return POS_Connector_Health::phase( 'push', $status, ( microtime( true ) - $started ) * 1000, array( 'sent' => 0, 'failed' => $decode_failures, 'batched' => 0 ), $decode_failures ? 'queue_payload_decode_failed' : '' );
		}

		$response = $client->post( '/api/integrations/wordpress/events', array( 'events' => $events ) );
		if ( ! $response['ok'] ) {
			// The whole batch failed to be *delivered* — not to be applied — so
			// every row keeps its place in the queue and gets another attempt.
			foreach ( $by_id as $id ) {
				POS_Connector_Queue::mark_failed( $id, $response['error'] );
			}
			POS_Connector_Log::error( 'push', $response['error'] );
			return POS_Connector_Health::phase(
				'push',
				POS_Connector_Health::PHASE_FAILED,
				( microtime( true ) - $started ) * 1000,
				array( 'sent' => 0, 'failed' => count( $by_id ) + $decode_failures, 'batched' => count( $by_id ), 'payloadBytes' => $bytes - 128 * count( $by_id ), 'storedBytes' => $stored_bytes ),
				$response['error']
			);
		}

		$sent   = array();
		$failed = $decode_failures;
		$error  = $decode_failures ? 'queue_payload_decode_failed' : '';
		$unacknowledged = $by_id;
		foreach ( (array) ( isset( $response['data']['results'] ) ? $response['data']['results'] : array() ) as $result ) {
			$delivery_id = isset( $result['deliveryId'] ) ? $result['deliveryId'] : '';
			if ( ! isset( $unacknowledged[ $delivery_id ] ) ) {
				continue;
			}
			unset( $unacknowledged[ $delivery_id ] );
			// "duplicate" is a success: the app already has this event, which is
			// exactly what a retry after a timeout is supposed to discover.
				if ( isset( $result['status'] ) && in_array( $result['status'], array( 'processed', 'duplicate', 'deferred' ), true ) ) {
				$sent[] = $by_id[ $delivery_id ];
			} else {
				++$failed;
				if ( '' === $error ) {
					$error = isset( $result['error'] ) ? (string) $result['error'] : 'rejected';
				}
				POS_Connector_Queue::mark_failed( $by_id[ $delivery_id ], isset( $result['error'] ) ? $result['error'] : 'rejected' );
			}
		}

		foreach ( $unacknowledged as $id ) {
			++$failed;
			POS_Connector_Queue::mark_failed( $id, 'missing_delivery_ack' );
		}
		if ( $unacknowledged && '' === $error ) {
			$error = 'missing_delivery_ack';
		}
		POS_Connector_Queue::mark_sent( $sent );
		POS_Connector_Log::info( 'push', sprintf( 'ارسال‌شده: %d، ناموفق: %d', count( $sent ), $failed ) );
		// A batch the app rejected row by row is delivered but not applied in
		// full: `partial`, never `ok` (#1206 P0).
		$status = $failed > 0 ? ( count( $sent ) > 0 ? POS_Connector_Health::PHASE_PARTIAL : POS_Connector_Health::PHASE_FAILED ) : POS_Connector_Health::PHASE_OK;
		return POS_Connector_Health::phase(
			'push',
			$status,
			( microtime( true ) - $started ) * 1000,
			array( 'sent' => count( $sent ), 'failed' => $failed, 'batched' => count( $by_id ), 'payloadBytes' => $bytes - 128 * count( $by_id ), 'storedBytes' => $stored_bytes ),
			$error
		);
	}

	/**
	 * Lease jobs from the app, apply each to WooCommerce, and report back.
	 *
	 * Returns a structured phase (#1206 P0). Two things a count cannot say:
	 * applying without a successful ACK leaves the app holding the job as
	 * pending — so a re-apply happens — and a `skipped` ack is a deliberate
	 * decision, not a success. Both are visible here.
	 *
	 * @return array{phase:string,status:string,durationMs:int,counts:array<string,int>,error:string}
	 */
	public static function pull_jobs( POS_Connector_Client $client ) {
		$started  = microtime( true );
		$response = $client->post( '/api/integrations/wordpress/jobs' );
		if ( ! $response['ok'] ) {
			POS_Connector_Log::error( 'pull', $response['error'] );
			return POS_Connector_Health::phase(
				'pull',
				POS_Connector_Health::PHASE_FAILED,
				( microtime( true ) - $started ) * 1000,
				array( 'applied' => 0, 'failed' => 0, 'jobs' => 0 ),
				$response['error']
			);
		}

		$jobs = isset( $response['data']['jobs'] ) ? (array) $response['data']['jobs'] : array();
		if ( empty( $jobs ) ) {
			return POS_Connector_Health::phase(
				'pull',
				POS_Connector_Health::PHASE_EMPTY,
				( microtime( true ) - $started ) * 1000,
				array( 'applied' => 0, 'failed' => 0, 'jobs' => 0 )
			);
		}

		$results = array();
		$applied = 0;
		$skipped = 0;
		$failed  = 0;
		$error   = '';
		foreach ( $jobs as $job ) {
			$job    = (array) $job;
			$job_id = isset( $job['id'] ) ? (string) $job['id'] : '';
			$type   = isset( $job['type'] ) ? (string) $job['type'] : 'unknown';
			if ( '' === $job_id ) {
				// Nothing to ack against, so applying it could only produce
				// work the app would lease out again.
				POS_Connector_Log::error( 'job:' . $type, 'missing_job_id' );
				continue;
			}
			// The lease generation this job was handed out under (issue #942,
			// F01). Echoed in every ack for the job: if this run's lease
			// expired and the app re-leased the job — possibly with a newer
			// payload — the app ignores this run's ack instead of letting it
			// close the newer attempt. Absent against an older app, which
			// then falls back to its status guard.
			$ack = array( 'id' => $job_id );
			if ( ! empty( $job['leaseToken'] ) ) {
				$ack['leaseToken'] = (string) $job['leaseToken'];
			}
			// `Throwable`, not `Exception`: apply_job calls into WooCommerce and
			// WordPress, where a deleted product or a plugin conflict raises a
			// PHP `Error` — which `catch ( Exception )` does not catch. One such
			// job aborted the whole run *before the ack below*, so every job
			// already applied above it was never reported done, its lease
			// expired, and it was applied a second time on the next run. For
			// `refund_create` that is a second refund against the same order.
			try {
				$outcome = self::apply_job( $job );
				if ( is_string( $outcome ) && 0 === strpos( $outcome, 'skipped:' ) ) {
					// Deliberately not applied — this site's policy switch for
					// the field is off (issue #942, F10). Acking `done` would
					// tell the app the store now holds a value it never
					// received; `skipped` keeps the app's last-pushed record
					// honest.
					$ack['status'] = 'skipped';
					$ack['error']  = substr( $outcome, strlen( 'skipped:' ) );
					$results[]     = $ack;
					++$skipped;
					continue;
				}
				$ack['status'] = 'done';
				if ( is_array( $outcome ) ) {
					$ack['result'] = $outcome;
				}
				if ( 'post_body_read' === $type ) {
					// A large editor body must not make the other jobs' ACK batch fail.
					$read_ack = $client->post( '/api/integrations/wordpress/jobs/ack', array( 'results' => array( $ack ) ) );
					if ( ! $read_ack['ok'] ) {
						throw new Exception( $read_ack['error'] );
					}
				} else {
					$results[] = $ack;
				}
				++$applied;
			} catch ( Throwable $e ) {
				$ack['status'] = 'failed';
				// A failed job has no result to return. In particular, an editor
				// body that failed its own single-job ack must not ride in the
				// batch below — the batch is exactly what the one-job path exists
				// to keep under the request-size limit.
				unset( $ack['result'] );
				$ack['error']  = POS_Connector_Log::scrub_urls( $e->getMessage() );
				$results[]     = $ack;
				if ( '' === $error ) {
					$error = $ack['error'];
				}
				++$failed;
				POS_Connector_Log::error( 'job:' . $type, $e->getMessage() );
			}
		}

		// Applying is not delivering (#1206 P0): until the app has this ACK
		// it still holds every job above as pending and will lease it again.
		$ack_error = '';
		if ( ! empty( $results ) ) {
			$ack = $client->post( '/api/integrations/wordpress/jobs/ack', array( 'results' => $results ) );
			if ( ! $ack['ok'] ) {
				// Worth its own log line: the work landed in WooCommerce but the
				// app still holds the jobs as pending, so they will be leased
				// again — the one state where a re-apply is not a no-op.
				POS_Connector_Log::error( 'ack', $ack['error'] );
				$ack_error = 'ack_' . $ack['error'];
			}
		}
		POS_Connector_Log::info( 'pull', sprintf( 'کار دریافتی: %d', count( $jobs ) ) );

		$counts = array( 'applied' => $applied, 'skipped' => $skipped, 'failed' => $failed, 'jobs' => count( $jobs ) );
		$status = POS_Connector_Health::PHASE_OK;
		if ( '' !== $ack_error ) {
			// Applied but unacknowledged is `partial`, never `failed`: the store
			// already holds the values, and a retry is the app's decision.
			$status = POS_Connector_Health::PHASE_PARTIAL;
			$error  = $ack_error;
		} elseif ( $failed > 0 ) {
			$status = $applied > 0 || $skipped > 0 ? POS_Connector_Health::PHASE_PARTIAL : POS_Connector_Health::PHASE_FAILED;
		} elseif ( $skipped > 0 && 0 === $applied ) {
			$status = POS_Connector_Health::PHASE_SKIPPED;
		}
		return POS_Connector_Health::phase( 'pull', $status, ( microtime( true ) - $started ) * 1000, $counts, $error );
	}

	/**
	 * Apply one job.
	 *
	 * Throws on failure rather than returning a flag: the caller turns a thrown
	 * message into the `failed` ack, and a job that half-applied must not be
	 * reported as done. The one non-throwing signal is a `'skipped:<reason>'`
	 * return: the job was deliberately not applied because this site's policy
	 * switch for the field is off, and the caller acks it `skipped` so the
	 * app never records an unwritten value as delivered (issue #942, F10).
	 */
	private static function ensure_reviewed_attribute( array $payload ) {
		$slug = isset( $payload['slug'] ) ? (string) $payload['slug'] : '';
		if ( ! preg_match( '/^[a-z0-9][a-z0-9_-]{0,27}$/D', $slug ) || empty( $payload['name'] ) || ! isset( $payload['terms'] ) || ! is_array( $payload['terms'] ) || count( $payload['terms'] ) > 100 ) {
			throw new Exception( 'invalid_attribute_mapping' );
		}
		// Lookup by canonical slug on every retry: a lost ACK must not create duplicates.
		$attribute_id = (int) wc_attribute_taxonomy_id_by_name( $slug );
		if ( ! $attribute_id ) {
			$attribute_id = wc_create_attribute( array( 'name' => (string) $payload['name'], 'slug' => $slug, 'type' => 'select' ) );
			if ( is_wp_error( $attribute_id ) ) {
				throw new Exception( $attribute_id->get_error_message() );
			}
		}
		$taxonomy = wc_attribute_taxonomy_name( $slug );
		if ( ! taxonomy_exists( $taxonomy ) ) {
			register_taxonomy( $taxonomy, array( 'product' ), array( 'hierarchical' => false, 'public' => false, 'show_ui' => false ) );
		}
		$terms = array();
		foreach ( $payload['terms'] as $wanted ) {
			if ( ! is_array( $wanted ) || empty( $wanted['local'] ) || empty( $wanted['name'] ) || empty( $wanted['slug'] ) ) {
				throw new Exception( 'invalid_attribute_mapping' );
			}
			$term = get_term_by( 'slug', (string) $wanted['slug'], $taxonomy );
			if ( ! $term ) {
				$created = wp_insert_term( (string) $wanted['name'], $taxonomy, array( 'slug' => (string) $wanted['slug'] ) );
				if ( is_wp_error( $created ) ) {
					throw new Exception( $created->get_error_message() );
				}
				$term = get_term( (int) $created['term_id'], $taxonomy );
			}
			if ( ! $term || is_wp_error( $term ) ) {
				throw new Exception( 'attribute_term_missing' );
			}
			$terms[ (string) $wanted['local'] ] = array( 'id' => (int) $term->term_id, 'name' => $term->name, 'slug' => $term->slug );
		}
		return array( 'attributeId' => (int) $attribute_id, 'taxonomy' => $taxonomy, 'terms' => (object) $terms );
	}

	private static function catalogue_review_term( $term ) {
		return array( 'id' => (int) $term->term_id, 'name' => $term->name, 'slug' => $term->slug );
	}

	private static function catalogue_review_terms( $taxonomy, $name ) {
		if ( '' === $name || ! taxonomy_exists( $taxonomy ) ) {
			return array();
		}
		$terms = get_terms( array( 'taxonomy' => $taxonomy, 'hide_empty' => false, 'name' => $name, 'number' => 20 ) );
		if ( is_wp_error( $terms ) ) {
			throw new Exception( 'catalogue_terms_unavailable' );
		}
		return array_map( array( __CLASS__, 'catalogue_review_term' ), $terms );
	}

	private static function catalogue_review_product( $product ) {
		$options = array();
		if ( $product->is_type( 'variation' ) ) {
			foreach ( $product->get_attributes() as $name => $option ) {
				$term = taxonomy_exists( $name ) ? get_term_by( 'slug', (string) $option, $name ) : false;
				$options[] = array( 'name' => wc_attribute_label( $name, $product ), 'option' => $term ? $term->name : (string) $option );
			}
		}
		$categories = array();
		foreach ( array_slice( $product->get_category_ids(), 0, 100 ) as $category_id ) {
			$category = get_term( $category_id, 'product_cat' );
			if ( $category && ! is_wp_error( $category ) ) {
				$categories[] = self::catalogue_review_term( $category );
			}
		}
		return array(
			'id' => (int) $product->get_id(),
			'name' => mb_substr( (string) $product->get_name(), 0, 300 ),
			'sku' => (string) $product->get_sku(),
			'type' => $product->get_type(),
			'parent' => $product->get_parent_id() ? (int) $product->get_parent_id() : null,
			'options' => $options,
			'categories' => $categories,
		);
	}

	private static function review_catalogue_product( array $payload ) {
		global $wpdb;
		$sku = (string) ( $payload['sku'] ?? '' );
		if ( '' === $sku || strlen( $sku ) > 480 ) {
			throw new Exception( 'catalogue_missing_sku' );
		}
		// Include variations and detect legacy duplicate SKUs instead of taking
		// the first result from WooCommerce's single-id convenience lookup.
		$ids = $wpdb->get_col( $wpdb->prepare(
			"SELECT product_id FROM {$wpdb->wc_product_meta_lookup} WHERE sku = %s ORDER BY product_id LIMIT 10",
			$sku
		) );
		$matches = array();
		$variations = array();
		foreach ( $ids as $id ) {
			$product = wc_get_product( (int) $id );
			if ( ! $product || 'trash' === $product->get_status() ) {
				continue;
			}
			$matches[] = self::catalogue_review_product( $product );
			if ( $product->is_type( 'variable' ) && count( $ids ) === 1 ) {
				foreach ( array_slice( $product->get_children(), 0, 101 ) as $child_id ) {
					$child = wc_get_product( $child_id );
					if ( $child ) {
						$variations[] = self::catalogue_review_product( $child );
					}
				}
			}
		}
		$attributes = array();
		foreach ( array_slice( (array) ( $payload['specs'] ?? array() ), 0, 9 ) as $spec ) {
			$slug = (string) ( $spec['slug'] ?? '' );
			$attribute_id = wc_attribute_taxonomy_id_by_name( $slug );
			if ( $attribute_id ) {
				$attribute = wc_get_attribute( $attribute_id );
				$attributes[] = array(
					'id' => (int) $attribute_id, 'name' => $attribute->name, 'slug' => $attribute->slug,
					'terms' => self::catalogue_review_terms( $attribute->slug, (string) $spec['value'] ),
				);
			}
		}
		return array(
			'matches' => $matches, 'variations' => $variations, 'attributes' => $attributes,
			'categories' => self::catalogue_review_terms( 'product_cat', (string) ( $payload['category'] ?? '' ) ),
			'brands' => self::catalogue_review_terms( 'product_brand', (string) ( $payload['brand'] ?? '' ) ),
		);
	}

	private static function catalogue_publish_taxonomies( array &$payload ) {
		$create = ! empty( $payload['__catalogueAllowCreate'] );
		$ack = array( 'category' => null, 'brand' => null, 'terms' => array() );
		foreach ( array( 'Category' => 'product_cat', 'Brand' => 'product_brand' ) as $key => $taxonomy ) {
			$wanted = $payload[ '__catalogue' . $key ] ?? null;
			if ( ! $wanted ) {
				continue;
			}
			$term = ! empty( $wanted['id'] ) ? get_term( (int) $wanted['id'], $taxonomy ) : get_term_by( 'slug', $wanted['slug'], $taxonomy );
			if ( ! $term || is_wp_error( $term ) ) {
				if ( ! $create || ! empty( $wanted['id'] ) || 'Category' !== $key ) {
					throw new Exception( 'publication_review:taxonomy_changed' );
				}
				$created = wp_insert_term( $wanted['name'], $taxonomy, array( 'slug' => $wanted['slug'] ) );
				if ( is_wp_error( $created ) ) {
					throw new Exception( 'publication_review:taxonomy_changed' );
				}
				$term = get_term( (int) $created['term_id'], $taxonomy );
			}
			if ( ! $term || is_wp_error( $term ) || $term->slug !== $wanted['slug'] || $term->name !== $wanted['name'] ) {
				throw new Exception( 'publication_review:taxonomy_changed' );
			}
			$payload[ 'Category' === $key ? 'categories' : 'brands' ] = array( array( 'id' => (int) $term->term_id ) );
			$ack[ strtolower( $key ) ] = self::catalogue_review_term( $term );
		}

		foreach ( (array) ( $payload['__catalogueAttributes'] ?? array() ) as $spec ) {
			$id = ! empty( $spec['attributeId'] ) ? (int) $spec['attributeId'] : wc_attribute_taxonomy_id_by_name( $spec['slug'] );
			$attribute = $id ? wc_get_attribute( $id ) : null;
			if ( ! empty( $spec['attributeId'] ) && ! $attribute ) {
				throw new Exception( 'publication_review:attribute_changed' );
			}
			$wanted = $spec['term'] ?? null;
			if ( $wanted ) {
				$term = get_term( (int) $wanted['id'], $attribute->slug );
				if ( ! $term || is_wp_error( $term ) || $term->slug !== $wanted['slug'] || $term->name !== $wanted['name'] ) {
					throw new Exception( 'publication_review:attribute_term_changed' );
				}
				$term_data = self::catalogue_review_term( $term );
				$taxonomy = $attribute->slug;
			} else {
				if ( ! $create ) {
					throw new Exception( 'publication_review:attribute_term_missing' );
				}
				$ensured = self::ensure_reviewed_attribute( array(
					'slug' => $attribute ? preg_replace( '/^pa_/', '', $attribute->slug ) : $spec['slug'],
					'name' => $spec['field'],
					'terms' => array( array( 'local' => 'value', 'name' => $spec['value'], 'slug' => $spec['termSlug'] ) ),
				) );
				$id = $ensured['attributeId'];
				$taxonomy = $ensured['taxonomy'];
				$term_data = (array) $ensured['terms'];
				$term_data = $term_data['value'];
				if ( $term_data['name'] !== $spec['value'] ) {
					throw new Exception( 'publication_review:attribute_term_changed' );
				}
			}
			$payload['attributes'][] = array( 'id' => $id, 'visible' => true, 'variation' => false, 'options' => array( $term_data['name'] ) );
			$ack['terms'][] = array_merge( $term_data, array( 'field' => $spec['field'], 'local' => $spec['value'], 'attributeId' => $id, 'taxonomy' => $taxonomy ) );
		}
		return $ack;
	}

	private static function publish_product( array $payload ) {
		global $wpdb;
		$operation = isset( $payload['__operationId'] ) ? (string) $payload['__operationId'] : '';
		if ( '' === $operation ) {
			throw new Exception( 'publication_review:operation_id_missing' );
		}
		$lock = 'bizamiz_product_' . substr( hash( 'sha256', $operation ), 0, 40 );
		if ( '1' !== (string) $wpdb->get_var( $wpdb->prepare( 'SELECT GET_LOCK(%s, 5)', $lock ) ) ) {
			throw new Exception( 'publication_locked' );
		}
		try {
			$target = isset( $payload['__targetRemoteId'] ) ? (int) $payload['__targetRemoteId'] : 0;
			$parent = isset( $payload['__parentRemoteId'] ) ? (int) $payload['__parentRemoteId'] : 0;
			$sku = isset( $payload['sku'] ) ? (string) $payload['sku'] : '';
			if ( $target <= 0 ) {
				$existing = wc_get_product_id_by_sku( $sku );
				if ( $existing ) {
					$product = wc_get_product( $existing );
					if ( ! $product || $product->get_meta( '_bizamiz_publication_id', true ) !== $operation || (int) $product->get_parent_id() !== $parent || $product->get_type() !== ( $payload['__wooType'] ?? '' ) ) {
						throw new Exception( 'publication_review:sku_already_exists' );
					}
					$result = array( 'remoteId' => (int) $existing );
					if ( ! empty( $payload['__catalogueMetadataOnly'] ) && ! $parent ) {
						$result['taxonomy'] = self::catalogue_publish_taxonomies( $payload );
					}
					return $result;
				}
			} else {
				$product = self::product_for_job( $target, $parent );
				$wanted_type = isset( $payload['__wooType'] ) ? (string) $payload['__wooType'] : '';
				if ( $product->get_type() !== $wanted_type || (int) $product->get_parent_id() !== $parent ) {
					throw new Exception( 'publication_review:remote_type_mismatch' );
				}
				if ( ! empty( $payload['__linkOnly'] ) ) {
					if ( $product->get_sku() !== $sku ) {
						throw new Exception( 'publication_review:link_sku_mismatch' );
					}
					if ( isset( $payload['__catalogueVariationOptions'] ) &&
						self::catalogue_review_product( $product )['options'] !== $payload['__catalogueVariationOptions'] ) {
						throw new Exception( 'publication_review:variation_options_changed' );
					}
					return array( 'remoteId' => $target );
				}
			}
			$catalogue_ack = ! empty( $payload['__catalogueMetadataOnly'] ) && ! $target && ! $parent
				? self::catalogue_publish_taxonomies( $payload )
				: null;
			$request = new WP_REST_Request( $target > 0 ? 'PUT' : 'POST' );
			foreach ( array( 'name', 'sku', 'status', 'description', 'short_description', 'attributes', 'type', 'regular_price', 'categories', 'brands' ) as $key ) {
				if ( array_key_exists( $key, $payload ) ) {
					$request->set_param( $key, $payload[ $key ] );
				}
			}
			if ( $parent > 0 ) {
				$parent_product = wc_get_product( $parent );
				if ( ! $parent_product || ! $parent_product->is_type( 'variable' ) ) {
					throw new Exception( 'publication_review:invalid_parent' );
				}
				$request->set_param( 'product_id', $parent );
			}
			if ( $target > 0 ) {
				$request->set_param( 'id', $target );
			} else {
				$request->set_param( 'meta_data', array( array( 'key' => '_bizamiz_publication_id', 'value' => $operation ) ) );
			}
			$controller = $parent > 0 ? new WC_REST_Product_Variations_Controller() : new WC_REST_Products_Controller();
			$response = $target > 0 ? $controller->update_item( $request ) : $controller->create_item( $request );
			if ( is_wp_error( $response ) ) {
				throw new Exception( 'publication_' . $response->get_error_code() );
			}
			$data = $response->get_data();
			if ( empty( $data['id'] ) ) {
				throw new Exception( 'publication_invalid_remote_ack' );
			}
			return array_merge( array( 'remoteId' => (int) $data['id'] ), $catalogue_ack ? array( 'taxonomy' => $catalogue_ack ) : array() );
		} finally {
			$wpdb->get_var( $wpdb->prepare( 'SELECT RELEASE_LOCK(%s)', $lock ) );
		}
	}

	private static function apply_job( array $job ) {
		$settings = pos_connector_settings();
		$type     = isset( $job['type'] ) ? $job['type'] : '';
		$payload  = isset( $job['payload'] ) && is_array( $job['payload'] ) ? $job['payload'] : array();
		// A variation's updates must be applied to the variation, which
		// `wc_get_product()` also returns for a variation id — but the parent
		// id is sent precisely so a store with an unusual product class can be
		// sure which object it was given.
		$remote   = isset( $job['remoteId'] ) ? (int) $job['remoteId'] : 0;
		$parent   = isset( $job['parentRemoteId'] ) ? (int) $job['parentRemoteId'] : 0;

		switch ( $type ) {
			case 'cron_probe':
				// #1206 P0: the app asked for proof that its scheduler runs. This
				// job being applied already means the pull ran inside a cron
				// invocation; the probe adds a *second*, separately scheduled
				// one, so the app is not trusting a single lucky pass.
				$requested = isset( $payload['probeId'] ) ? (string) $payload['probeId'] : '';
				if ( ! POS_Connector_Health::probe_id_is_valid( $requested ) ) {
					throw new Exception( 'invalid_probe_id' );
				}
				// The app's id is kept, so its own record and the telemetry that
				// eventually arrives name the same probe.
				$probe = self::schedule_cron_probe( 'app', $requested );
				return array( 'probeId' => $probe['id'], 'requestedProbeId' => $requested, 'dueAt' => $probe['due_at'] );

			case 'taxonomy_ensure':
				return self::ensure_reviewed_attribute( $payload );
			case 'stock':
				if ( empty( $settings['apply_stock'] ) ) {
					// The owner switched this off on the accounting side.
					// Nothing went wrong and nothing was written, so this is
					// neither `done` (the store does not hold the value) nor
					// `failed` (retrying six times changes nothing): the
					// caller acks it `skipped` (issue #942, F10).
					return 'skipped:apply_stock_disabled';
				}
				$product = self::product_for_job( $remote, $parent );
				if ( ! array_key_exists( 'stock_quantity', $payload ) ) {
					throw new Exception( 'missing_stock_quantity' );
				}
				$product->set_manage_stock( true );
				$product->set_stock_quantity( (int) $payload['stock_quantity'] );
				$product->save();
				return;

			case 'price':
				if ( empty( $settings['apply_prices'] ) ) {
					// Same policy skip as `stock` above — acked `skipped`,
					// never `done` (issue #942, F10).
					return 'skipped:apply_prices_disabled';
				}
				$product = self::product_for_job( $remote, $parent );
				if ( ! array_key_exists( 'regular_price', $payload ) ) {
					throw new Exception( 'missing_regular_price' );
				}
				$product->set_regular_price( (string) $payload['regular_price'] );
				// A sale price above the new regular price would silently keep
				// the old, lower number in front of customers.
				if ( '' !== $product->get_sale_price() && (float) $product->get_sale_price() > (float) $payload['regular_price'] ) {
					$product->set_sale_price( '' );
				}
				$product->save();
				return;

			case 'catalogue_product_review':
				return self::review_catalogue_product( $payload );

			case 'product_publish':
				return self::publish_product( $payload );

			case 'product_update':
				// A whole-field update from the accounting dashboard. The field
				// list was validated on the app side; here it is applied field
				// by field so an unknown key cannot be written blind.
				$product = self::product_for_job( $remote, $parent );
				$allowed = array(
					'name'              => 'set_name',
					'regular_price'     => 'set_regular_price',
					'sale_price'        => 'set_sale_price',
					'stock_quantity'    => 'set_stock_quantity',
					'manage_stock'      => 'set_manage_stock',
					'status'            => 'set_status',
					'description'       => 'set_description',
					'short_description' => 'set_short_description',
				);
				$applied = false;
				foreach ( $allowed as $field => $setter ) {
					if ( ! array_key_exists( $field, $payload ) ) {
						continue;
					}
					$value = $payload[ $field ];
					if ( 'manage_stock' === $field ) {
						$value = (bool) $value;
					} elseif ( 'stock_quantity' === $field ) {
						$value = (int) $value;
					} else {
						$value = (string) $value;
					}
					$product->{$setter}( $value );
					$applied = true;
				}
				if ( ! $applied ) {
					throw new Exception( 'empty_product_update' );
				}
				$product->save();
				return;

			case 'order_status':
				$order = wc_get_order( $remote );
				if ( ! $order ) {
					throw new Exception( 'order_not_found' );
				}
				if ( ! isset( $payload['status'] ) ) {
					throw new Exception( 'missing_status' );
				}
				// `set_status` does not persist; without an explicit save the
				// change would be acked and then vanish.
				$order->set_status( (string) $payload['status'] );
				$order->save();
				return;

				case 'refund_create':
					$order_remote = isset( $payload['__orderRemoteId'] ) ? (int) $payload['__orderRemoteId'] : $remote;
					$order = wc_get_order( $order_remote );
					if ( ! $order ) {
						throw new Exception( 'order_not_found' );
					}
					if ( ! isset( $payload['amount'] ) ) {
						throw new Exception( 'missing_amount' );
					}
					$operation_id = isset( $payload['__operationId'] ) ? (string) $payload['__operationId'] : '';
					if ( '' === $operation_id ) {
						throw new Exception( 'operation_id_missing_for_non_idempotent_refund' );
					}
					if ( '' !== $operation_id ) {
						foreach ( $order->get_refunds() as $existing_refund ) {
							if ( $existing_refund && $existing_refund->get_meta( '_pos_operation_id', true ) === $operation_id ) {
								return;
							}
						}
					}
					// `api_refund` is deliberately forced false: this app records
					// that a refund was agreed, it does not move money through a
					// payment gateway. Crediting a card is the store's business.
					$refund = wc_create_refund(
					array(
						'amount'     => (string) $payload['amount'],
						'reason'     => isset( $payload['reason'] ) ? (string) $payload['reason'] : '',
							'order_id'   => $order_remote,
						'refund_id'  => 0,
						'restock_items' => true,
					)
				);
					if ( is_wp_error( $refund ) ) {
						throw new Exception( $refund->get_error_message() );
					}
					if ( '' !== $operation_id && $refund ) {
						$refund->update_meta_data( '_pos_operation_id', $operation_id );
						$refund->save();
					}
					return;

			case 'catalogue_export':
				// Deferred: this job is applied inside the fast lane's own time
				// budget, and reading the catalogue is what has no bound of its own.
				self::export_products( null, true );
				return;

			case 'customer_export':
				self::export_customers();
				return;

			case 'orders_export':
				// An explicit app request is a re-send, not the periodic sweep:
				// it keeps the old "queue every order in the window" behaviour.
				self::export_orders(
					isset( $payload['sinceDays'] ) && $payload['sinceDays'] ? (int) $payload['sinceDays'] : (int) $settings['resync_orders_days'],
					true
				);
				return;

			case 'content_export':
				self::export_content();
				return;

			case 'taxonomy_export':
				// Issue #939 TAX-12 — «همگام‌سازی از وب‌سایت» on the taxonomy
				// screen, in plugin mode: re-queue the tree only, without the
				// full catalogue sweep `catalogue_export` would run.
				self::enqueue_taxonomy_snapshot();
				return;

			case 'post_body_read':
				$post_type = $payload['postType'] ?? '';
				if ( 'product' === $post_type ) {
					$product = ! empty( $payload['postId'] ) ? wc_get_product( (int) $payload['postId'] ) : null;
					if ( ! $product ) {
						return array( 'error' => 'post_not_found' );
					}
					$modified = $product->get_date_modified();
					$answer = array(
						'content' => (string) $product->get_description(),
						'shortDescription' => (string) $product->get_short_description(),
						'modified' => $modified ? $modified->date( DATE_ATOM ) : null,
					);
					$encoded = wp_json_encode( $answer );
					return false === $encoded || strlen( $encoded ) > 1500000 ? array( 'error' => 'post_body_too_large' ) : $answer;
				}
				$post = ! empty( $payload['postId'] ) ? get_post( (int) $payload['postId'] ) : null;
				if ( ! in_array( $post_type, array( 'post', 'page' ), true ) || ! $post || $post_type !== $post->post_type ) {
					return array( 'error' => 'post_not_found' );
				}
				$modified = $post->post_modified ? mysql2date( DATE_ATOM, $post->post_modified ) : null;
				$answer = array( 'content' => (string) $post->post_content, 'modified' => $modified );
				$encoded = wp_json_encode( $answer );
				return false === $encoded || strlen( $encoded ) > 1500000 ? array( 'error' => 'post_body_too_large' ) : $answer;

			case 'post_upsert':
				self::apply_post_upsert( $payload );
				return;

			case 'media_update':
				self::apply_media_update( $payload );
				break;

			case 'media_create':
				self::apply_media_create( $remote, $payload );
				return;

				default:
					// Capability negotiation should prevent this. If it still happens,
					// fail the job loudly rather than ACK/drop an operation the plugin
					// does not understand.
					throw new Exception( 'plugin_version_unsupported:' . $type );
			}
		}

	/**
	 * Apply a create/update to a WordPress post or page.
	 *
	 * Field-by-field, the same closed-list discipline `product_update` uses:
	 * a payload key this plugin does not recognise is not written blind.
	 * The status is validated against WordPress's own set so a mis-sent value
	 * cannot push a page into an unknown state.
	 */
		private static function post_id_by_operation( $operation_id, $type ) {
			if ( '' === $operation_id ) {
				return 0;
			}
			$found = get_posts(
				array(
					'post_type'      => $type,
					'post_status'    => 'attachment' === $type ? array( 'inherit', 'publish', 'draft', 'pending', 'private', 'future', 'trash' ) : array( 'publish', 'draft', 'pending', 'private', 'future', 'trash' ),
					'posts_per_page' => 1,
					'fields'         => 'ids',
					'meta_key'       => '_pos_operation_id', // phpcs:ignore WordPress.DB.SlowDBQuery.slow_db_query_meta_key
					'meta_value'     => $operation_id, // phpcs:ignore WordPress.DB.SlowDBQuery.slow_db_query_meta_value
				)
			);
			return empty( $found ) ? 0 : (int) $found[0];
		}

	/**
	 * A taxonomy's terms as the app's picker wants them: id, name, parent and
	 * how many posts use it. Capped — a site with thousands of tags must not put
	 * thousands of entries into every handshake.
	 */
	private static function post_terms_payload( $taxonomy ) {
		if ( ! taxonomy_exists( $taxonomy ) ) {
			return array();
		}
		$terms = get_terms(
			array(
				'taxonomy'   => $taxonomy,
				'hide_empty' => false,
				'number'     => 60,
				'orderby'    => 'count',
				'order'      => 'DESC',
			)
		);
		if ( is_wp_error( $terms ) || ! is_array( $terms ) ) {
			return array();
		}
		$out = array();
		foreach ( $terms as $term ) {
			if ( ! isset( $term->term_id, $term->name ) ) {
				continue;
			}
			$out[] = array(
				'id'     => (int) $term->term_id,
				'name'   => (string) $term->name,
				'parent' => isset( $term->parent ) ? (int) $term->parent : 0,
				'count'  => isset( $term->count ) ? (int) $term->count : 0,
			);
		}
		return $out;
	}

	/**
	 * Term ids from a pushed list: positive integers only, de-duplicated, bounded
	 * — a name or a fraction is refused rather than resolved to something else.
	 */
	private static function term_ids_from_payload( $raw, $max ) {
		if ( ! is_array( $raw ) ) {
			throw new Exception( 'invalid_term_list' );
		}
		if ( count( $raw ) > $max ) {
			throw new Exception( 'too_many_terms' );
		}
		$ids = array();
		foreach ( $raw as $value ) {
			$id = (int) $value;
			if ( $id <= 0 || (string) $id !== (string) $value ) {
				throw new Exception( 'invalid_term_list' );
			}
			$ids[] = $id;
		}
		return array_values( array_unique( $ids ) );
	}

	/**
	 * The app's schedule as WordPress's `post_date_gmt`, or '' when the push
	 * carries none. Only the documented shape is accepted: UTC,
	 * `YYYY-MM-DDTHH:MM:SS`, no zone suffix, and strictly in the future.
	 */
	private static function post_date_gmt_from_payload( array $payload ) {
		if ( ! isset( $payload['date_gmt'] ) || '' === trim( (string) $payload['date_gmt'] ) ) {
			return '';
		}
		$raw  = trim( (string) $payload['date_gmt'] );
		$when = DateTimeImmutable::createFromFormat( '!Y-m-d\TH:i:s', $raw, new DateTimeZone( 'UTC' ) );
		if ( ! $when || $when->format( 'Y-m-d\TH:i:s' ) !== $raw ) {
			throw new Exception( 'invalid_schedule_date' );
		}
		if ( $when->getTimestamp() <= time() ) {
			throw new Exception( 'schedule_date_in_past' );
		}
		return $when->format( 'Y-m-d H:i:s' );
	}

	private static function apply_post_upsert( array $payload ) {
			$type         = isset( $payload['post_type'] ) && 'page' === $payload['post_type'] ? 'page' : 'post';
			$id           = isset( $payload['id'] ) ? (int) $payload['id'] : 0;
			$operation_id = isset( $payload['__operationId'] ) ? sanitize_text_field( (string) $payload['__operationId'] ) : '';
			if ( $id <= 0 && '' === $operation_id ) {
				throw new Exception( 'operation_id_missing_for_non_idempotent_post_create' );
			}
			if ( $id <= 0 && '' !== $operation_id ) {
				$existing_by_operation = self::post_id_by_operation( $operation_id, $type );
				if ( $existing_by_operation > 0 ) {
					return;
				}
			}

			$allowed_status = array( 'publish', 'draft', 'pending', 'private', 'future' );
		$data           = array();
		if ( isset( $payload['title'] ) ) {
			$data['post_title'] = sanitize_text_field( (string) $payload['title'] );
		}
		if ( isset( $payload['content'] ) ) {
			// Content is the owner's own HTML from their own accounting app;
			// wp_kses_post keeps the same tag set the post editor allows.
			$data['post_content'] = wp_kses_post( (string) $payload['content'] );
		}
		if ( isset( $payload['excerpt'] ) ) {
			// Keep intentional excerpt line breaks while using WordPress's safe text-field sanitizer.
			$data['post_excerpt'] = sanitize_textarea_field( (string) $payload['excerpt'] );
		}
		if ( isset( $payload['slug'] ) ) {
			$data['post_name'] = sanitize_title( (string) $payload['slug'] );
		}
		if ( isset( $payload['status'] ) ) {
			$status = (string) $payload['status'];
			if ( ! in_array( $status, $allowed_status, true ) ) {
				throw new Exception( 'invalid_post_status' );
			}
			$data['post_status'] = $status;
		}
		// The featured image (#1215 P2-5) is not a post field: WordPress stores
		// it as `_thumbnail_id` meta, so it is applied after the write. 0 is
		// WordPress's own "no thumbnail" and the only way to clear one.
		$featured_media = null;
		if ( isset( $payload['featured_media'] ) ) {
			$featured_media = (int) $payload['featured_media'];
			if ( $featured_media < 0 ) {
				throw new Exception( 'invalid_featured_media' );
			}
			if ( $featured_media > 0 ) {
				$attachment = get_post( $featured_media );
				if ( ! $attachment || 'attachment' !== $attachment->post_type ) {
					throw new Exception( 'featured_media_not_attachment' );
				}
			}
		}

		if ( empty( $data ) && null === $featured_media ) {
			throw new Exception( 'empty_post_update' );
		}

		// Categories and tags (#1215, P2-5), by id and only for posts: WordPress
		// has no categories for pages, and silently dropping them would look
		// like a save that worked.
		if ( isset( $payload['categories'] ) ) {
			if ( 'post' !== $type ) {
				throw new Exception( 'categories_not_supported_for_pages' );
			}
			$data['post_category'] = self::term_ids_from_payload( $payload['categories'], 20 );
		}
		if ( isset( $payload['tags'] ) ) {
			$data['tags_input'] = self::term_ids_from_payload( $payload['tags'], 50 );
		}

		// Scheduling (#1215, P2-5): the app sends WordPress's own `date_gmt`, in
		// UTC and without a zone suffix. Anything else is refused rather than
		// guessed — a mis-parsed offset schedules a post an hour off.
		$scheduled_gmt = self::post_date_gmt_from_payload( $payload );
		if ( '' !== $scheduled_gmt ) {
			$data['post_date_gmt'] = $scheduled_gmt;
			// wp_update_post ignores a changed date unless this flag says the
			// date itself is an intentional edit.
			$data['edit_date'] = true;
		}

		if ( $id > 0 ) {
			$exists = get_post( $id );
			if ( ! $exists || $exists->post_type !== $type ) {
				throw new Exception( 'post_not_found' );
			}
			// "future" without a future date publishes on the next cron pass. If
			// this push carries no date, keep the site's own schedule — and refuse
			// when there is none to keep.
			if ( isset( $data['post_status'] ) && 'future' === $data['post_status'] && '' === $scheduled_gmt ) {
				$kept = $exists->post_date_gmt && '0000-00-00 00:00:00' !== $exists->post_date_gmt
					? strtotime( $exists->post_date_gmt . ' UTC' )
					: false;
				if ( 'future' !== $exists->post_status || ! $kept || $kept <= time() ) {
					throw new Exception( 'schedule_date_required' );
				}
			}
			$data['ID']          = $id;
			$data['post_type']   = $type;
			// An image-only save must not carry `post_status`: wp_update_post
			// would otherwise re-assert whatever status the app last saw.
			$result              = wp_update_post( $data, true );
		} else {
			$data['post_type']   = $type;
			$data['post_status'] = isset( $data['post_status'] ) ? $data['post_status'] : 'draft';
			if ( 'future' === $data['post_status'] && '' === $scheduled_gmt ) {
				throw new Exception( 'schedule_date_required' );
			}
			$result              = wp_insert_post( $data, true );
		}
			if ( is_wp_error( $result ) ) {
				throw new Exception( $result->get_error_message() );
			}
			if ( '' !== $operation_id ) {
				update_post_meta( (int) $result, '_pos_operation_id', $operation_id );
			}
			if ( null !== $featured_media ) {
				if ( $featured_media > 0 ) {
					if ( ! set_post_thumbnail( (int) $result, $featured_media ) ) {
						throw new Exception( 'featured_media_apply_failed' );
					}
				} else {
					delete_post_thumbnail( (int) $result );
				}
			}
		}

		/**
		 * Create a media attachment from a URL the manager supplied (the image
	 * picker references files already on the store or on a public URL).
	 */
	/** Serialize a non-idempotent import and commit attachment, meta and event
	 * together. A killed PHP process rolls back the entire InnoDB transaction;
	 * its connection-scoped advisory lock is automatically released as well.
	 */
	private static function apply_media_create( $remote_id, array $payload ) {
		global $wpdb;
		$operation_id = isset( $payload['__operationId'] ) ? sanitize_text_field( (string) $payload['__operationId'] ) : '';
		if ( '' === $operation_id ) {
			throw new Exception( 'operation_id_missing_for_non_idempotent_media_create' );
		}
		if ( ! POS_Connector_Queue::maybe_install() ) {
			throw new Exception( 'media_queue_unavailable' );
		}
		// Fail closed on legacy MyISAM installs: pretending transactions work
		// would recreate the exact import/meta crash window this guard closes.
		foreach ( array( $wpdb->posts, $wpdb->postmeta, $wpdb->options, POS_Connector_Queue::table_name() ) as $table ) {
			$engine = $wpdb->get_var( $wpdb->prepare( 'SELECT ENGINE FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = %s', $table ) );
			if ( 'innodb' !== strtolower( (string) $engine ) ) {
				throw new Exception( 'media_requires_innodb' );
			}
		}
		self::media_payload_lock( 0 ); // Verify multiple/nested named-lock support.
		$lock = 'pos_media_' . substr( hash( 'sha256', $wpdb->prefix . $operation_id ), 0, 48 );
		if ( '1' !== (string) $wpdb->get_var( $wpdb->prepare( 'SELECT GET_LOCK(%s, 0)', $lock ) ) ) {
			throw new Exception( 'media_operation_busy' );
		}
		$attachment_id = 0;
		try {
			if ( false === $wpdb->query( 'START TRANSACTION' ) ) {
				throw new Exception( 'media_transaction_failed' );
			}
			$existing = self::post_id_by_operation( $operation_id, 'attachment' );
			if ( $existing > 0 ) {
				self::enqueue_media_confirmation( $existing );
			} else {
				if ( empty( $payload['url'] ) ) {
					throw new Exception( 'missing_media_url' );
				}
				require_once ABSPATH . 'wp-admin/includes/media.php';
				require_once ABSPATH . 'wp-admin/includes/file.php';
				require_once ABSPATH . 'wp-admin/includes/image.php';
				require_once __DIR__ . '/class-pos-media-import.php';
				// Trusted WP plugins may replace the importer (also permits a
				// deterministic local fixture in the core hook/transaction tests).
				$import = apply_filters( 'pos_media_import_callback', array( 'POS_Connector_Media_Import', 'create' ) );
				$attachment_id = call_user_func( $import, (string) $payload['url'], isset( $payload['title'] ) ? sanitize_text_field( $payload['title'] ) : '' );
				if ( is_wp_error( $attachment_id ) ) {
					$attachment_id = 0;
					throw new Exception( 'media_import_failed' );
				}
				do_action( 'pos_media_after_import', $attachment_id, $operation_id );
				if ( ! update_post_meta( $attachment_id, '_pos_operation_id', $operation_id ) ) {
					throw new Exception( 'media_operation_stamp_failed' );
				}
				// A fault-injection seam used by the real WP transaction test.
				do_action( 'pos_media_before_commit', $attachment_id, $operation_id );
				self::enqueue_media_confirmation( $attachment_id );
			}
			if ( false === $wpdb->query( 'COMMIT' ) ) {
				throw new Exception( 'media_commit_failed' );
			}
		} catch ( \Throwable $error ) {
			if ( $attachment_id > 0 ) {
				wp_delete_attachment( $attachment_id, true );
			}
			$wpdb->query( 'ROLLBACK' );
			throw $error;
		} finally {
			$wpdb->get_var( $wpdb->prepare( 'SELECT RELEASE_LOCK(%s)', $lock ) );
		}
	}

	private static function media_usage( $id ) {
		global $wpdb;
		$featured = (int) $wpdb->get_var( $wpdb->prepare( "SELECT COUNT(*) FROM {$wpdb->postmeta} WHERE meta_key = '_thumbnail_id' AND meta_value = %s", (string) $id ) );
		$gallery = (int) $wpdb->get_var( $wpdb->prepare( "SELECT COUNT(*) FROM {$wpdb->postmeta} WHERE meta_key = '_product_image_gallery' AND FIND_IN_SET(%s, meta_value)", (string) $id ) );
		$url = wp_get_attachment_url( $id );
		$embedded = (int) $wpdb->get_var( $wpdb->prepare( "SELECT COUNT(*) FROM {$wpdb->posts} WHERE post_type IN ('post','page','product') AND post_status <> 'trash' AND (post_content REGEXP %s OR post_content LIKE %s)", 'wp-image-' . (int) $id . '([^0-9]|$)', '%' . $wpdb->esc_like( $url ?: 'pos_no_url_match' ) . '%' ) );
		return array( 'featured' => $featured, 'galleries' => $gallery, 'embedded' => $embedded, 'total' => $featured + $gallery + $embedded, 'checked_at' => gmdate( 'c' ), 'note' => 'External links and custom plugin references cannot be exhaustively detected.' );
	}

	private static function apply_media_update( array $payload ) {
		global $wpdb;
		$id = isset( $payload['attachment_id'] ) ? (int) $payload['attachment_id'] : 0;
		$op = isset( $payload['__operationId'] ) ? (string) $payload['__operationId'] : '';
		$action = isset( $payload['action'] ) ? (string) $payload['action'] : '';
		if ( ! $id || ! $op || ! in_array( $action, array( 'inspect', 'update', 'trash', 'restore' ), true ) ) throw new Exception( 'invalid_media_command' );
		if ( ! POS_Connector_Queue::maybe_install() ) throw new Exception( 'media_queue_unavailable' );
		foreach ( array( $wpdb->posts, $wpdb->postmeta, $wpdb->options, POS_Connector_Queue::table_name() ) as $table ) {
			if ( 'innodb' !== strtolower( (string) $wpdb->get_var( $wpdb->prepare( 'SELECT ENGINE FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = %s', $table ) ) ) ) throw new Exception( 'media_requires_innodb' );
		}
		$lock = self::media_payload_lock( $id );
		if ( '1' !== (string) $wpdb->get_var( $wpdb->prepare( 'SELECT GET_LOCK(%s, 5)', $lock ) ) ) throw new Exception( 'media_payload_busy' );
		try {
			if ( false === $wpdb->query( 'START TRANSACTION' ) ) throw new Exception( 'media_transaction_failed' );
			$wpdb->get_var( $wpdb->prepare( "SELECT ID FROM {$wpdb->posts} WHERE ID = %d FOR UPDATE", $id ) );
			clean_post_cache( $id );
			$post = get_post( $id );
			if ( ! $post || 'attachment' !== $post->post_type ) throw new Exception( 'attachment_not_found' );
			$key = '_pos_edit_' . hash( 'sha256', $op );
			if ( ! get_post_meta( $id, $key, true ) ) {
				if ( 'inspect' !== $action && (string) get_post_meta( $id, '_pos_content_revision', true ) !== (string) $payload['expected_revision'] ) throw new Exception( 'media_revision_conflict' );
				if ( 'trash' === $action ) {
					if ( ! defined( 'MEDIA_TRASH' ) || ! MEDIA_TRASH || ! defined( 'EMPTY_TRASH_DAYS' ) || EMPTY_TRASH_DAYS <= 0 ) throw new Exception( 'media_trash_unsupported' );
					$usage = self::media_usage( $id );
					if ( $usage['total'] > 0 && empty( $payload['acknowledge_usage'] ) ) throw new Exception( 'media_in_use' );
					if ( 'trash' !== $post->post_status && ! wp_trash_post( $id ) ) throw new Exception( 'media_trash_failed' );
				} elseif ( 'restore' === $action ) {
					if ( 'trash' === $post->post_status && ! wp_untrash_post( $id ) ) throw new Exception( 'media_restore_failed' );
				} elseif ( 'update' === $action ) {
					$fields = isset( $payload['fields'] ) && is_array( $payload['fields'] ) ? $payload['fields'] : array();
					$data = array( 'ID' => $id );
					foreach ( array( 'title' => 'post_title', 'caption' => 'post_excerpt', 'description' => 'post_content' ) as $input => $field ) {
						if ( isset( $fields[ $input ] ) ) $data[ $field ] = sanitize_textarea_field( $fields[ $input ] );
					}
					if ( isset( $fields['alt_text'] ) ) update_post_meta( $id, '_wp_attachment_image_alt', sanitize_text_field( $fields['alt_text'] ) );
					if ( is_wp_error( wp_update_post( $data, true ) ) ) throw new Exception( 'media_update_failed' );
				}
				update_post_meta( $id, $key, 'done' );
			}
			self::enqueue_media_confirmation( $id, true );
			if ( false === $wpdb->query( 'COMMIT' ) ) throw new Exception( 'media_commit_failed' );
		} catch ( \Throwable $error ) { $wpdb->query( 'ROLLBACK' ); clean_post_cache( $id ); throw $error; }
		finally { $wpdb->get_var( $wpdb->prepare( 'SELECT RELEASE_LOCK(%s)', $lock ) ); }
	}

	private static function enqueue_media_confirmation( $attachment_id, $include_usage = false ) {
		$post = get_post( $attachment_id );
		if ( ! $post || 'attachment' !== $post->post_type ) {
			throw new Exception( 'media_confirmation_attachment_missing' );
		}
		$queued = self::safe_enqueue_callable(
			'content.updated',
			'attachment:' . $attachment_id,
			static function () use ( $post, $include_usage ) {
				$payload = self::content_payload( $post );
				if ( $include_usage ) $payload['usage'] = self::media_usage( $post->ID );
				return $payload;
			}
		);
		if ( ! $queued ) {
			throw new Exception( 'media_confirmation_enqueue_failed' );
		}
	}

	/**
	 * The product a job targets, resolving a variation through its parent.
	 *
	 * `wc_get_product()` accepts a variation id and returns the variation, so
	 * the parent is not strictly required — but it is sent, and using it means
	 * a store where a variation id collides with a product id (it happens after
	 * a bad import) still updates the right object.
	 */
	private static function product_for_job( $remote_id, $parent_id = 0 ) {
		$product = wc_get_product( (int) $remote_id );
		if ( $product && $parent_id > 0 && $product->get_parent_id() && (int) $product->get_parent_id() !== $parent_id ) {
			// The id resolved to an object under a different parent than the
			// job named. Trust the parent and re-resolve from it, rather than
			// writing to a variation that happens to share the id.
			$found  = null;
			$parent = wc_get_product( $parent_id );
			// A parent that no longer exists is not a reason to fatal.
			// `wc_get_product()` returns false for a deleted product, and
			// calling ->get_children() on that raised a PHP Error that took the
			// whole cron run down with it — every remaining job unapplied.
			if ( $parent ) {
				foreach ( $parent->get_children() as $child_id ) {
					if ( (int) $child_id === (int) $remote_id ) {
						$found = wc_get_product( $child_id );
						break;
					}
				}
			}
			$product = $found ? $found : $product;
		}
		if ( ! $product ) {
			throw new Exception( 'product_not_found' );
		}
		return $product;
	}

	/**
	 * Send the whole catalogue as ordinary product events.
	 *
	 * This is what «همگام‌سازی محصولات» does in plugin mode: the app cannot read
	 * the store, so it asks, and the answer arrives through the same event path
	 * a single product edit uses. Queued rather than posted directly, so it
	 * inherits the queue's batching and retry instead of trying to push a
	 * thousand products inside one cron run.
	 *
	 * Simple and variable-parent products are queried first, then variations
	 * separately — `wc_get_products` does not return variations unless
	 * explicitly asked with `type=>'variation'`, and a variable product's
	 * children are the sellable units (each with its own stock, price and SKU)
	 * that a missing variation query would silently skip.
	 *
	 * Grouped and external products are included: they are real catalogue rows
	 * with a real type, and leaving them out is what made the app treat an
	 * unrecognised type as "skip".
	 */

	/**
	 * Keyset (cursor) paging for the export sweeps.
	 *
	 * The sweeps used to page with OFFSET (`page` / `paged`): on a live
	 * store, a row inserted or deleted mid-sweep shifts every later page,
	 * so rows are skipped or queued twice — and each page costs the
	 * database a scan of everything before it. Ordering by ID and resuming
	 * from the last ID seen (`ID > cursor`) makes each batch begin exactly
	 * where the previous one ended, whatever changed underneath, at a
	 * constant cost per batch. The filter is attached only around the one
	 * query it belongs to, so nothing else (payload builders included) can
	 * wander into it. Orders keyset on their modified timestamp instead —
	 * see export_orders().
	 */
	private static $export_id_cursor = 0;

	/** `posts_where` half of the cursor: products and content. */
	public static function export_id_cursor_where( $where ) {
		global $wpdb;
		return $where . $wpdb->prepare( " AND {$wpdb->posts}.ID > %d", self::$export_id_cursor ); // phpcs:ignore WordPress.DB.PreparedSQL.InterpolatedNotPrepared -- table name only; the value is prepared.
	}

	/** `pre_user_query` half of the cursor: the customer book. */
	public static function export_user_id_cursor_where( $query ) {
		global $wpdb;
		$query->query_where .= $wpdb->prepare( " AND {$wpdb->users}.ID > %d", self::$export_id_cursor ); // phpcs:ignore WordPress.DB.PreparedSQL.InterpolatedNotPrepared -- table name only; the value is prepared.
	}

	private static function product_export_state_key( $sync_id ) {
		return 'pos_connector_product_export_' . $sync_id;
	}

	/**
	 * Exports that have started and not finished: run id => saved state.
	 * The saved place is the whole truth about one — a cron event that died,
	 * or a continuation that never fired, loses nothing.
	 */
	public static function pending_product_exports() {
		global $wpdb;
		$prefix = 'pos_connector_product_export_';
		$names  = $wpdb->get_col(
			$wpdb->prepare(
				"SELECT option_name FROM {$wpdb->options} WHERE option_name LIKE %s",
				$wpdb->esc_like( $prefix ) . '%'
			)
		);
		$out = array();
		foreach ( (array) $names as $name ) {
			$sync_id = substr( (string) $name, strlen( $prefix ) );
			$state   = get_option( (string) $name, false );
			if ( preg_match( '/\A[a-f0-9-]{36}\z/i', $sync_id ) && is_array( $state ) ) {
				$out[ $sync_id ] = $state;
			}
		}
		return $out;
	}

	/** One single event per run id; never two. */
	private static function schedule_product_export_continuation( $sync_id, $delay = 5 ) {
		$args = array( (string) $sync_id );
		if ( ! wp_next_scheduled( POS_CONNECTOR_CRON_PRODUCT_EXPORT, $args ) ) {
			if ( false === wp_schedule_single_event( time() + max( 1, (int) $delay ), POS_CONNECTOR_CRON_PRODUCT_EXPORT, $args ) ) {
				POS_Connector_Log::error( 'export', 'product_export_continuation_schedule_failed' );
			}
		}
	}

	private static function schedule_pending_product_exports() {
		foreach ( array_keys( self::pending_product_exports() ) as $sync_id ) {
			self::schedule_product_export_continuation( $sync_id );
		}
	}

	/**
	 * Finish a content walk that ran out of budget (#1206).
	 *
	 * One event, no arguments: the cursor itself names the snapshot. Re-added on
	 * every tick while a cursor exists, which is what makes a lost event (cron
	 * option rebuilt, a run that died) recoverable instead of a stranded walk.
	 */
	private static function schedule_content_export_continuation( $delay = 5 ) {
		if ( null === POS_Connector_Export_Cursor::get( 'content' ) ) {
			return;
		}
		if ( ! wp_next_scheduled( POS_CONNECTOR_CRON_CONTENT_EXPORT ) ) {
			if ( false === wp_schedule_single_event( time() + max( 1, (int) $delay ), POS_CONNECTOR_CRON_CONTENT_EXPORT ) ) {
				POS_Connector_Log::error( 'export', 'content_export_continuation_schedule_failed' );
			}
		}
	}

	/** The fast lane puts back a content continuation that was never scheduled. */
	private static function schedule_pending_content_export() {
		self::schedule_content_export_continuation();
	}

	/** Continue a chunked content export from its saved place. */
	public static function continue_content_export() {
		if ( null === POS_Connector_Export_Cursor::get( 'content' ) ) {
			return;
		}
		$settings = pos_connector_settings();
		if ( empty( $settings['enabled'] ) ) {
			return;
		}
		$gate = self::gate();
		if ( true !== $gate['state'] ) {
			// Paused or unreachable: the cursor stays, and the fast lane puts
			// this event back on its next tick.
			return;
		}
		self::export_content();
	}

	/** Continue a chunked catalogue export from its saved place. */
	public static function continue_product_export( $sync_id ) {
		$sync_id = (string) $sync_id;
		if ( ! preg_match( '/\A[a-f0-9-]{36}\z/i', $sync_id ) || ! is_array( get_option( self::product_export_state_key( $sync_id ), false ) ) ) {
			return;
		}
		$settings = pos_connector_settings();
		if ( empty( $settings['enabled'] ) || empty( $settings['sync_products'] ) ) {
			return;
		}
		$gate = self::gate();
		if ( true !== $gate['state'] ) {
			// Paused or unreachable: the saved place stays, and the fast lane
			// (`schedule_pending_product_exports()`) puts the event back.
			return;
		}
		self::export_products( $sync_id );
	}

	/**
	 * Queue the whole catalogue as ordinary product events — in slices.
	 *
	 * One call reads for at most EXPORT_TIME_BUDGET_SECONDS, saves where it
	 * stopped (a keyset cursor, like every other sweep here) and schedules the
	 * rest as a single cron event. The catalogue is therefore read over
	 * several ticks; the completion marker is queued only after the last
	 * slice, behind every product, so the app advances its watermark exactly
	 * as it did when this ran in one request.
	 *
	 * Calling it while an export is already in flight joins that export — a
	 * button pressed twice, or the hourly sweep arriving before the last one
	 * finished, must not start a second pass over the same catalogue.
	 *
	 * @param string|null $sync_id Resume this run (cron continuation), or start/join one.
	 * @param bool        $defer   Create the run but leave the first slice to a cron event
	 *                             (callers that are themselves inside a time budget).
	 * @return int Products and variations queued so far.
	 */
	public static function export_products( $sync_id = null, $defer = false, $force = true ) {
		if ( null === $sync_id || '' === $sync_id ) {
			foreach ( self::pending_product_exports() as $running_id => $running ) {
				if ( time() - (int) ( isset( $running['started_at'] ) ? $running['started_at'] : 0 ) < self::PRODUCT_EXPORT_MAX_AGE_SECONDS ) {
					self::schedule_product_export_continuation( $running_id );
					return (int) $running['parents'] + (int) $running['variations'];
				}
				delete_option( self::product_export_state_key( $running_id ) );
			}
			$sync_id = wp_generate_uuid4();
			$state   = array(
				'phase'      => 'parents',
				'force'      => (bool) $force,
				'cursor'     => 0,
				'parents'    => 0,
				'variations' => 0,
				// Variation-like rows met in the parents pass; queued after the
				// variation pass so parents still land before any variation.
				'deferred'   => array(),
				'started_at' => time(),
			);
			if ( ! add_option( self::product_export_state_key( $sync_id ), $state, '', 'no' ) ) {
				POS_Connector_Log::error( 'export', 'product_export_state_create_failed' );
				return 0;
			}
			if ( $defer ) {
				self::schedule_product_export_continuation( $sync_id, 1 );
				return 0;
			}
		} else {
			$sync_id = (string) $sync_id;
			if ( ! preg_match( '/\A[a-f0-9-]{36}\z/i', $sync_id ) ) {
				return 0;
			}
			$state = get_option( self::product_export_state_key( $sync_id ), false );
			if ( ! is_array( $state ) ) {
				return 0;
			}
		}

		// One reader at a time: a cron continuation and `wp pos-connector export
		// products` must not both walk the same cursor.
		$store = new POS_Connector_Option_Lock_Store();
		$token = POS_Connector_Lock::acquire( 'product_export', self::EXPORT_TIME_BUDGET_SECONDS + 90, time(), $store );
		if ( false === $token ) {
			return (int) $state['parents'] + (int) $state['variations'];
		}
		$state_key = self::product_export_state_key( $sync_id );
		$started   = microtime( true );
		try {
			while ( 'done' !== $state['phase'] ) {
				$state = self::product_export_step( $state, $sync_id );
				if ( 'done' === $state['phase'] ) {
					delete_option( $state_key );
					self::finish_active_manual_job(
						'products',
						array(
							'products'   => (int) $state['parents'],
							'variations' => (int) $state['variations'],
						)
					);
					break;
				}
				// The place is saved after every slice, so a request killed mid-run
				// repeats at most one slice (queue rows coalesce by topic+id).
				update_option( $state_key, $state, false );
				if ( ( microtime( true ) - $started ) >= self::EXPORT_TIME_BUDGET_SECONDS ) {
					self::schedule_product_export_continuation( $sync_id );
					POS_Connector_Log::info(
						'export',
						sprintf( 'کاتالوگ در حال ارسال است؛ %d محصول و %d تنوع تاکنون در صف قرار گرفت.', (int) $state['parents'], (int) $state['variations'] )
					);
					return (int) $state['parents'] + (int) $state['variations'];
				}
			}
		} finally {
			POS_Connector_Lock::release( 'product_export', $token, $store );
		}

		POS_Connector_Log::info(
			'export',
			sprintf( '%d محصول و %d تنوع در صف ارسال قرار گرفت.', (int) $state['parents'], (int) $state['variations'] )
		);
		return (int) $state['parents'] + (int) $state['variations'];
	}

	/**
	 * Advance a catalogue export by one query's worth of work and return the new state.
	 *
	 * Phases, in order: `parents` (every product of every type and every
	 * non-trashed status), `variations` (the sellable children under variable
	 * products), `deferred` (variation-like rows an extension's type put in the
	 * first pass), `finish` (taxonomy snapshot, completion marker).
	 *
	 * No `type` filter in the parents pass on purpose. 1.0.x asked for
	 * `array( 'simple', 'variable' )`, which silently dropped grouped, external
	 * and every extension's own product type out of the catalogue. No
	 * `publish`-only filter either, since 1.3.0: the app's own REST pull reads
	 * `/products` with the store's default status filter — `any` — so a
	 * plugin-connected store whose owner keeps drafts or private products was
	 * exporting a smaller catalogue than the same store connected with consumer
	 * keys. Trash and auto-drafts stay out: they are not catalogue rows anywhere.
	 */
	private static function product_export_step( array $state, $sync_id ) {
		switch ( $state['phase'] ) {
			case 'parents':
				self::$export_id_cursor = (int) $state['cursor'];
				add_filter( 'posts_where', array( __CLASS__, 'export_id_cursor_where' ) );
				$products = wc_get_products(
					array(
						'limit'   => self::PRODUCT_EXPORT_BATCH,
						'status'  => array( 'publish', 'draft', 'pending', 'private', 'future' ),
						'orderby' => 'ID',
						'order'   => 'ASC',
						'return'  => 'objects',
					)
				);
				remove_filter( 'posts_where', array( __CLASS__, 'export_id_cursor_where' ) );
				foreach ( $products as $product ) {
					$state['cursor'] = max( (int) $state['cursor'], (int) $product->get_id() );
					// A variation is a `product_variation` post, so it is not in
					// this query — but a plugin that registers its own variation-
					// like type can be, so filter by the type, not by assumption.
					if ( 'variation' === $product->get_type() ) {
						$state['deferred'][] = (int) $product->get_id();
					} else {
						POS_Connector_Queue::enqueue( 'product.updated', $product->get_id(), self::product_payload( $product ), ! isset( $state['force'] ) || $state['force'] );
						++$state['parents'];
					}
				}
				if ( count( $products ) < self::PRODUCT_EXPORT_BATCH ) {
					$state['phase']  = 'variations';
					$state['cursor'] = 0;
				}
				return $state;

			case 'variations':
				self::$export_id_cursor = (int) $state['cursor'];
				add_filter( 'posts_where', array( __CLASS__, 'export_id_cursor_where' ) );
				$children = wc_get_products(
					array(
						'limit'   => self::PRODUCT_EXPORT_BATCH,
						'status'  => 'publish',
						'type'    => 'variation',
						'orderby' => 'ID',
						'order'   => 'ASC',
						'return'  => 'objects',
					)
				);
				remove_filter( 'posts_where', array( __CLASS__, 'export_id_cursor_where' ) );
				foreach ( $children as $variation ) {
					$state['cursor'] = max( (int) $state['cursor'], (int) $variation->get_id() );
					POS_Connector_Queue::enqueue( 'product.updated', $variation->get_id(), self::product_payload( $variation ), ! isset( $state['force'] ) || $state['force'] );
					++$state['variations'];
				}
				if ( count( $children ) < self::PRODUCT_EXPORT_BATCH ) {
					$state['phase'] = 'deferred';
				}
				return $state;

			case 'deferred':
				// Taken in slices too: the list is normally empty, but it is
				// whatever a third-party product type put there.
				$slice = array_splice( $state['deferred'], 0, self::PRODUCT_EXPORT_BATCH );
				foreach ( $slice as $variation_id ) {
					$product = wc_get_product( $variation_id );
					if ( $product ) {
						POS_Connector_Queue::enqueue( 'product.updated', $product->get_id(), self::product_payload( $product ), ! isset( $state['force'] ) || $state['force'] );
						++$state['variations'];
					}
				}
				if ( empty( $state['deferred'] ) ) {
					$state['phase'] = 'finish';
				}
				return $state;

			case 'finish':
			default:
				$taxonomy_terms = self::enqueue_taxonomy_snapshot();
				POS_Connector_Queue::enqueue(
					'catalogue.sync_completed',
					$sync_id,
					array(
						'id'             => $sync_id,
						'type'           => 'catalogue',
						'products'       => (int) $state['parents'],
						'variations'     => (int) $state['variations'],
						'taxonomy_terms' => $taxonomy_terms,
					)
				);
				$state['phase'] = 'done';
				return $state;
		}
	}

	/** The five manual jobs a button may queue. */
	const MANUAL_JOB_KINDS = array( 'sync', 'products', 'orders', 'customers', 'content' );

	/**
	 * The bounded record of the last press of each manual job (#1206 UX-03).
	 *
	 * One small map in the settings option, never a table: five kinds, five
	 * records, no growth with the scheduler's cadence. Live export cursors
	 * override the stored status on read, so a walk that outlives the cron event
	 * that started it is still `processing` — not a stale "completed".
	 *
	 * @return array<string,array<string,mixed>>
	 */
	public static function manual_jobs() {
		$settings = pos_connector_settings();
		return isset( $settings['manual_jobs'] ) && is_array( $settings['manual_jobs'] ) ? $settings['manual_jobs'] : array();
	}

	/**
	 * Record one transition of a manual job.
	 *
	 * `queued` while a job is already in flight is the same job, not a new
	 * press: resetting its clock would make a double-click look like progress.
	 * Every other transition stamps the one timestamp it means, and counts are
	 * bounded so a bad caller cannot grow the option.
	 *
	 * @param string $kind   sync|products|orders|customers|content.
	 * @param string $status queued|running|processing|completed|partial|failed.
	 * @param array  $counts Verified counters (pushed, applied, products…).
	 * @param string $error  Sanitized reason a terminal state is not `completed`.
	 * @return void
	 */
	public static function note_manual_job( $kind, $status, array $counts = array(), $error = '' ) {
		$kind     = (string) $kind;
		$status   = (string) $status;
		$statuses = array( 'queued', 'running', 'processing', 'completed', 'partial', 'failed', 'paused' );
		if ( ! in_array( $kind, self::MANUAL_JOB_KINDS, true ) || ! in_array( $status, $statuses, true ) ) {
			return;
		}
		$jobs    = self::manual_jobs();
		$record  = isset( $jobs[ $kind ] ) && is_array( $jobs[ $kind ] ) ? $jobs[ $kind ] : array();
		$current = isset( $record['status'] ) ? (string) $record['status'] : '';
		if ( 'queued' === $status && in_array( $current, array( 'queued', 'running', 'processing' ), true ) ) {
			return;
		}
		$now = current_time( 'mysql', true );
		if ( 'queued' === $status ) {
			// A press after a terminal record is a new job, with a new identity.
			$record               = array( 'id' => wp_generate_uuid4() );
			$record['queued_at']  = $now;
		}
		if ( empty( $record['id'] ) ) {
			$record['id'] = wp_generate_uuid4();
		}
		if ( empty( $record['queued_at'] ) ) {
			$record['queued_at'] = $now;
		}
		if ( 'running' === $status ) {
			$record['started_at'] = $now;
		}
		if ( 'processing' === $status && empty( $record['started_at'] ) ) {
			$record['started_at'] = $now;
		}
		if ( in_array( $status, array( 'completed', 'partial', 'failed', 'paused' ), true ) ) {
			$record['completed_at'] = $now;
		}
		$clean = array();
		foreach ( $counts as $key => $value ) {
			$clean[ substr( (string) $key, 0, 20 ) ] = (int) $value;
			if ( count( $clean ) >= 10 ) {
				break;
			}
		}
		$record['status'] = $status;
		$record['counts'] = $clean;
		$record['error']  = substr( (string) $error, 0, 200 );
		$jobs[ $kind ]    = $record;
		// Keep exactly the five kinds; an older build's extra key is dropped.
		$jobs = array_intersect_key( $jobs, array_fill_keys( self::MANUAL_JOB_KINDS, true ) );
		pos_connector_update_settings( array( 'manual_jobs' => $jobs ) );
	}

	/**
	 * Close the manual record only if the job it belongs to is still active.
	 *
	 * The catalogue and content exports continue in their own cron events after
	 * the manual job that started them has returned. When the walk finally
	 * finishes, that continuation — not the button — is the thing that can
	 * truthfully say «completed».
	 *
	 * @param string $kind   products|content.
	 * @param array  $counts Verified counters from the finished walk.
	 * @param string $error  Empty on success.
	 * @return void
	 */
	public static function finish_active_manual_job( $kind, array $counts = array(), $error = '' ) {
		$jobs    = self::manual_jobs();
		$current = isset( $jobs[ $kind ]['status'] ) ? (string) $jobs[ $kind ]['status'] : '';
		if ( ! in_array( $current, array( 'running', 'processing' ), true ) ) {
			return;
		}
		self::note_manual_job( $kind, '' === $error ? 'completed' : 'failed', $counts, $error );
	}

	/**
	 * The live evidence that a manual job is still processing, if there is any.
	 *
	 * These are the same cursors the sweeps themselves resume from; the screen
	 * reads them rather than inventing a percentage. `counts` carries only what
	 * is actually known — products/variations read, open customer exports — and
	 * a walk with no total says so instead of showing `n/n`.
	 *
	 * @param string $kind sync|products|orders|customers|content.
	 * @return array{counts:array<string,int>,detail:array<string,mixed>}|null
	 */
	public static function manual_job_processing( $kind ) {
		switch ( (string) $kind ) {
			case 'products':
				$pending = self::pending_product_exports();
				if ( empty( $pending ) ) {
					return null;
				}
				$parents    = 0;
				$variations = 0;
				$fresh      = 0;
				foreach ( $pending as $state ) {
					// A state older than the max age is what the exporter itself
					// treats as abandoned; reporting it as processing would keep a
					// dead walk on screen forever.
					$started = isset( $state['started_at'] ) ? (int) $state['started_at'] : 0;
					if ( $started > 0 && ( time() - $started ) > self::PRODUCT_EXPORT_MAX_AGE_SECONDS ) {
						continue;
					}
					++$fresh;
					$parents    += isset( $state['parents'] ) ? (int) $state['parents'] : 0;
					$variations += isset( $state['variations'] ) ? (int) $state['variations'] : 0;
				}
				if ( $fresh < 1 ) {
					return null;
				}
				return array(
					'counts' => array( 'products' => $parents, 'variations' => $variations, 'exports' => $fresh ),
					'detail' => array( 'exports' => $fresh ),
				);
			case 'orders':
				$cursor = POS_Connector_Export_Cursor::get( 'orders' );
				if ( null === $cursor ) {
					return null;
				}
				if ( ( time() - (int) ( isset( $cursor['updated_at'] ) ? $cursor['updated_at'] : 0 ) ) > POS_Connector_Export_Cursor::MAX_AGE_SECONDS ) {
					return null;
				}
				return array(
					'counts' => array(),
					'detail' => array( 'boundary' => isset( $cursor['ts'] ) ? (int) $cursor['ts'] : 0 ),
				);
			case 'customers':
				$open = self::open_customer_exports();
				if ( $open < 1 ) {
					return null;
				}
				return array( 'counts' => array( 'exports' => $open ), 'detail' => array( 'exports' => $open ) );
			case 'content':
				$cursor = POS_Connector_Export_Cursor::get( 'content' );
				if ( null === $cursor ) {
					return null;
				}
				if ( ( time() - (int) ( isset( $cursor['updated_at'] ) ? $cursor['updated_at'] : 0 ) ) > POS_Connector_Export_Cursor::MAX_AGE_SECONDS ) {
					return null;
				}
				return array(
					'counts' => array(),
					'detail' => array(
						'type'   => isset( $cursor['type'] ) ? (string) $cursor['type'] : '',
						'cursor' => isset( $cursor['cursor'] ) ? (int) $cursor['cursor'] : 0,
					),
				);
		}
		return null;
	}

	/** How many persisted customer exports are still open (autoloaded counter). */
	public static function open_customer_exports() {
		return max( 0, (int) get_option( self::CUSTOMER_EXPORT_OPEN_OPTION, 0 ) );
	}

	/**
	 * Finish a job that ran synchronously: the cycle's own verdict is the
	 * result. A null stats means no cycle ran at all, which is a failure — not
	 * an empty success.
	 *
	 * @param string     $kind  sync|orders|customers|content.
	 * @param array|null $stats `run()`'s return value.
	 * @return void
	 */
	private static function finish_manual_job( $kind, $stats ) {
		$live = self::manual_job_processing( $kind );
		if ( null !== $live ) {
			self::note_manual_job( $kind, 'processing', $live['counts'] );
			return;
		}
		if ( ! is_array( $stats ) ) {
			self::note_manual_job( $kind, 'failed', array(), 'no_cycle' );
			return;
		}
		if ( ! empty( $stats['paused'] ) ) {
			self::note_manual_job( $kind, 'paused', array(), 'paused_by_app' );
			return;
		}
		if ( ! empty( $stats['locked'] ) ) {
			self::note_manual_job( $kind, 'partial', array(), 'run_locked' );
			return;
		}
		$verdict = isset( $stats['verdict'] ) ? (string) $stats['verdict'] : '';
		$ok      = in_array(
			$verdict,
			array( POS_Connector_Health::PHASE_OK, POS_Connector_Health::PHASE_EMPTY, POS_Connector_Health::PHASE_SKIPPED ),
			true
		);
		$errors  = isset( $stats['errors'] ) && is_array( $stats['errors'] ) ? implode( ', ', array_map( 'strval', $stats['errors'] ) ) : '';
		self::note_manual_job(
			$kind,
			$ok ? 'completed' : ( POS_Connector_Health::PHASE_PARTIAL === $verdict ? 'partial' : 'failed' ),
			array(
				'pushed'  => isset( $stats['pushed'] ) ? (int) $stats['pushed'] : 0,
				'applied' => isset( $stats['applied'] ) ? (int) $stats['applied'] : 0,
			),
			$ok ? '' : $errors
		);
	}

	/**
	 * Run one queued button press (the callback of POS_CONNECTOR_CRON_MANUAL_JOB).
	 *
	 * The admin buttons used to do this work inside the web request, which
	 * LiteSpeed or PHP's own limit ended on a large store. They now schedule a
	 * single event and return; the same guards the button checks are checked
	 * again here, because the settings can change between the press and the run.
	 */
	public static function run_manual_job( $kind ) {
		$kind     = (string) $kind;
		$settings = pos_connector_settings();
		if ( empty( $settings['enabled'] ) || ! pos_connector_woocommerce_active() ) {
			self::note_manual_job( $kind, 'failed', array(), 'disabled' );
			return;
		}
		self::note_manual_job( $kind, 'running' );
		switch ( $kind ) {
			case 'sync':
				self::finish_manual_job( 'sync', self::run() );
				return;
			case 'products':
				$result = self::run_resync_products( true );
				if ( ! empty( $result['refused'] ) ) {
					self::note_manual_job(
						'products',
						'paused_by_app' === $result['refused'] ? 'paused' : 'failed',
						array(),
						(string) $result['refused']
					);
					return;
				}
				$live = self::manual_job_processing( 'products' );
				if ( null !== $live ) {
					self::note_manual_job( 'products', 'processing', $live['counts'] );
					return;
				}
				self::note_manual_job( 'products', 'completed', array( 'products' => (int) $result['queued'] ) );
				return;
			case 'orders':
				self::finish_manual_job( 'orders', self::run_resync_orders() );
				return;
			case 'customers':
				self::finish_manual_job( 'customers', self::run_resync_customers() );
				return;
			case 'content':
				self::finish_manual_job( 'content', self::run_resync_content() );
				return;
		}
	}

	/**
	 * Queue a cron probe (#1206 P0).
	 *
	 * Nothing here claims anything: a true return means WordPress recorded a
	 * single event due in a few seconds. `run_cron_probe()` is what turns that
	 * into evidence, and only a separate scheduler invocation can call it.
	 *
	 * @param string $origin       `admin` (the button) or `app` (a job from the panel).
	 * @param string $requested_id The correlation id the app minted, when it asked.
	 *                             Kept rather than replaced: one id per probe is the
	 *                             only way both sides can talk about the same probe.
	 * @return array The stored probe record.
	 */
	public static function schedule_cron_probe( $origin = 'admin', $requested_id = '' ) {
		$now   = time();
		$id    = POS_Connector_Health::probe_id_is_valid( $requested_id ) ? (string) $requested_id : bin2hex( random_bytes( 16 ) );
		$probe = array(
			'id'          => $id,
			'origin'      => 'app' === $origin ? 'app' : 'admin',
			'queued_at'   => gmdate( 'Y-m-d H:i:s', $now ),
			'due_at'      => gmdate( 'Y-m-d H:i:s', $now + 2 ),
			'executed_at' => '',
			'reported_at' => '',
			'error'       => '',
		);
		pos_connector_update_settings( array( 'cron_probe' => $probe ) );

		// Five seconds out, not zero: an event due "now" can be executed by the
		// same traffic tick that queued it, which would prove nothing about a
		// scheduler. A due-now crontab picks it up on its next pass.
		if ( false === wp_schedule_single_event( $now + 5, POS_CONNECTOR_CRON_PROBE, array( $id ) ) ) {
			$probe['error'] = 'schedule_failed';
			pos_connector_update_settings( array( 'cron_probe' => $probe ) );
			POS_Connector_Log::error( 'probe', 'schedule_failed' );
		}
		return $probe;
	}

	/**
	 * The probe's cron callback — the whole point of it.
	 *
	 * If this function is running, a real scheduler invocation executed a due
	 * event, which is the fact a connection test cannot establish. It then
	 * sends one signed handshake so the app learns the same thing, and records
	 * whether that report left. It never syncs data and never moves a success
	 * timestamp: a probe must be safe to press on a broken connection.
	 *
	 * @param string $id The correlation id the event was queued with.
	 */
	public static function run_cron_probe( $id ) {
		$settings = pos_connector_settings();
		$probe    = isset( $settings['cron_probe'] ) && is_array( $settings['cron_probe'] ) ? $settings['cron_probe'] : array();
		$id       = is_string( $id ) ? $id : '';
		// A stale or duplicated event (a schedule cleared and re-created, an id
		// that is not the current probe) is ignored rather than allowed to
		// overwrite a newer probe's evidence.
		if ( '' === $id || empty( $probe['id'] ) || ! hash_equals( (string) $probe['id'], $id ) ) {
			POS_Connector_Log::info( 'probe', 'stale_probe_ignored' );
			return;
		}

		$probe['executed_at'] = gmdate( 'Y-m-d H:i:s' );
		$probe['error']       = '';
		pos_connector_update_settings( array( 'cron_probe' => $probe ) );
		POS_Connector_Log::info( 'probe', 'executed_by_scheduler' );

		$client = POS_Connector_Client::from_settings();
		if ( ! $client ) {
			$probe['error'] = 'not_configured';
			pos_connector_update_settings( array( 'cron_probe' => $probe ) );
			return;
		}
		// One handshake carries the probe; its telemetry is what the app grades.
		$response = self::handshake( $client );
		if ( ! empty( $response['ok'] ) ) {
			$probe['reported_at'] = gmdate( 'Y-m-d H:i:s' );
			POS_Connector_Log::info( 'probe', 'telemetry_reported' );
		} else {
			$probe['error'] = 'report_failed:' . ( isset( $response['error'] ) ? (string) $response['error'] : 'unknown' );
			POS_Connector_Log::error( 'probe', $probe['error'] );
		}
		pos_connector_update_settings( array( 'cron_probe' => $probe ) );
	}

	/**
	 * Re-send orders changed in the last `$days` days, oldest changed first.
	 *
	 * `wc_get_orders` with `date_modified` is the whole point: it finds the
	 * orders that changed *since the last sweep*, including the ones whose
	 * hooks never fired. Bounded by ORDER_SWEEP_LIMIT *per batch* and keyset-paged so
	 * a store with a busy week is not silently truncated to the first 200 —
	 * the cap now bounds a single batch; the sweep walks batches until the window
	 * is drained or the hard ceiling is reached, and the log says when a
	 * ceiling was hit so the next sweep's shorter window still backfills.
	 */
	public static function export_orders( $days = 7, $force = false ) {
		$days  = max( 1, min( 365, (int) $days ) );
		$after = gmdate( 'Y-m-d H:i:s', time() - ( $days * DAY_IN_SECONDS ) );

		// Keyset over (date_modified, id): each batch resumes at the last
		// modified second seen (`>=`), and re-reads of that boundary second
		// are recognised by id and skipped — so orders changed mid-sweep
		// cannot shift the walk the way OFFSET paging let them. The cursor
		// is only sound if the store really returns modified-ascending
		// rows, so every batch is checked: one out-of-order row — or a full
		// page of orders sharing a single modified second, which the id
		// tiebreak cannot step over — abandons the cursor and the sweep
		// restarts with the old offset walk. Rows already queued coalesce
		// by (topic, remote_id), so re-walking costs no duplicates.
		$enqueued      = 0;
		$batches       = 0;
		$boundary_ts   = strtotime( $after );
		$boundary_seen = array();
		$cursor_failed = false;
		$ceiling_hit   = false;
		// #1206: a store with more than one run's worth of modified orders used
		// to re-walk the head of the window every time and never reach the tail,
		// so orders past the ceiling were never exported at all. The walk now
		// resumes where the last one stopped, inside the same window and age.
		$resumed = POS_Connector_Export_Cursor::resume( 'orders', array( 'days' => $days, 'after' => $after ) );
		if ( null !== $resumed && isset( $resumed['ts'] ) ) {
			$boundary_ts   = (int) $resumed['ts'];
			$boundary_seen = array_fill_keys( POS_Connector_Export_Cursor::seen_ids( isset( $resumed['seen'] ) ? (array) $resumed['seen'] : array() ), true );
		}
		while ( true ) {
			$orders = wc_get_orders(
				array(
					'limit'         => self::ORDER_SWEEP_LIMIT,
					'date_modified' => '>=' . gmdate( 'Y-m-d H:i:s', $boundary_ts ),
					'orderby'       => 'date_modified',
					'order'         => 'ASC',
					// Refunds and subscriptions are not orders; drafts and trashed
					// rows are not sales. `type` is explicit because HPOS returns
					// `shop_order_refund` rows for a status-only query, and a
					// refund object has no `get_refunds()` of its own — the walk
					// used to die there and never reach the orders after it.
					'type'          => 'shop_order',
					'status'        => array_keys( wc_get_order_statuses() ),
					'return'        => 'objects',
				)
			);
			if ( ! $orders ) {
				break;
			}
			$fresh       = 0;
			$previous_ts = null;
			foreach ( $orders as $order ) {
				$modified = $order->get_date_modified();
				$ts       = $modified ? $modified->getTimestamp() : $boundary_ts;
				if ( null !== $previous_ts && $ts < $previous_ts ) {
					$cursor_failed = true;
					break;
				}
				$previous_ts = $ts;
				$order_id    = (int) $order->get_id();
				if ( $ts < $boundary_ts || ( $ts === $boundary_ts && isset( $boundary_seen[ $order_id ] ) ) ) {
					continue;
				}
				$payload     = self::order_payload( $order );
				$fingerprint = POS_Connector_Queue::fingerprint_for( 'order.updated', $payload );
				if ( $force || ! POS_Connector_Queue::reconcile_swept_state( 'order.updated', $order_id, $fingerprint ) ) {
					POS_Connector_Queue::enqueue( 'order.updated', $order_id, $payload );
					++$enqueued;
				}
				++$fresh;
				if ( $ts !== $boundary_ts ) {
					$boundary_ts   = $ts;
					$boundary_seen = array();
				}
				$boundary_seen[ $order_id ] = true;
			}
			if ( $cursor_failed ) {
				break;
			}
			if ( count( $orders ) < self::ORDER_SWEEP_LIMIT ) {
				break;
			}
			if ( 0 === $fresh ) {
				$cursor_failed = true;
				break;
			}
			// Hard ceiling: 100 batches of the page size (20k orders) keeps
			// one cron run finite on a runaway backlog; the next sweep
			// drains more.
			if ( ++$batches >= 100 ) {
				$ceiling_hit = true;
				break;
			}
		}

		if ( $cursor_failed ) {
			// The walk cannot be resumed soundly; the offset fallback below
			// re-reads from the start of the window on its own budget.
			POS_Connector_Export_Cursor::clear( 'orders' );
			POS_Connector_Log::info(
				'export',
				'پیمایش کلیدی سفارش‌ها قابل اتکا نبود؛ پیمایش صفحه‌ای از ابتدا انجام شد.'
			);
			$cursor_failed = true; // Kept set: the fallback's own walk is not resumable.
			$enqueued = 0;
			$page     = 1;
			do {
				$orders = wc_get_orders(
					array(
						'limit'         => self::ORDER_SWEEP_LIMIT,
						'offset'        => ( $page - 1 ) * self::ORDER_SWEEP_LIMIT,
						'date_modified' => '>' . $after,
						'orderby'       => 'date',
						'order'         => 'ASC',
						'type'          => 'shop_order',
						'status'        => array_keys( wc_get_order_statuses() ),
						'return'        => 'objects',
					)
				);
				foreach ( $orders as $order ) {
					$payload     = self::order_payload( $order );
					$fingerprint = POS_Connector_Queue::fingerprint_for( 'order.updated', $payload );
					if ( $force || ! POS_Connector_Queue::reconcile_swept_state( 'order.updated', $order->get_id(), $fingerprint ) ) {
						POS_Connector_Queue::enqueue( 'order.updated', $order->get_id(), $payload );
						++$enqueued;
					}
				}
				++$page;
			} while ( count( $orders ) === self::ORDER_SWEEP_LIMIT && $page <= 100 );
			$ceiling_hit = $page > 100;
		}

		if ( $ceiling_hit && $cursor_failed ) {
			// The offset fallback re-walks from the head by design (the cursor
			// was unsound). Saying so is better than pretending to resume.
			POS_Connector_Log::info(
				'export',
				'سقف پیمایش سفارش‌ها در این اجرا پر شد؛ باقی‌مانده در اجرای بعدی ارسال می‌شود.'
			);
		} elseif ( $ceiling_hit ) {
			POS_Connector_Export_Cursor::set(
				'orders',
				array(
					'days'  => $days,
					'after' => $after,
					'ts'    => $boundary_ts,
					'seen'  => POS_Connector_Export_Cursor::seen_ids( array_keys( $boundary_seen ) ),
				)
			);
			POS_Connector_Log::info(
				'export',
				'سقف پیمایش سفارش‌ها در این اجرا پر شد؛ اجرای بعدی از همین نقطه ادامه می‌دهد.'
			);
		} else {
			// Drained: the window is covered, so nothing is owed. (Clearing is
			// also what keeps a completed sweep from resuming into itself.)
			POS_Connector_Export_Cursor::clear( 'orders' );
			// A manual «بازخوانی سفارش‌ها» that needed a later sweep can now
			// truthfully close its record (#1206 UX-03).
			self::finish_active_manual_job( 'orders', array( 'orders' => (int) $enqueued ) );
		}

		$sync_id = wp_generate_uuid4();
		POS_Connector_Queue::enqueue(
			'orders.sync_completed',
			$sync_id,
			array(
				'id'    => $sync_id,
				'type'  => 'orders',
				'count' => $enqueued,
				'days'  => $days,
			)
		);
		POS_Connector_Log::info(
			'export',
			sprintf( '%d سفارشِ %d روز گذشته در صف ارسال قرار گرفت.', $enqueued, $days )
		);
		return $enqueued;
	}

	private static function customer_export_state_key( $sync_id ) {
		return 'pos_connector_customer_export_' . $sync_id;
	}

	/**
	 * Find one bounded, keyset-paginated batch from the union of Woo customer
	 * roles and users with a recorded order. The cursor is a user id rather than
	 * an offset, so inserts/deletes during the export cannot shift later pages.
	 */
	private static function customer_export_user_ids_after( $after_id, $limit ) {
		global $wpdb;
		$capabilities_key = $wpdb->get_blog_prefix() . 'capabilities';
		$sql              = "SELECT DISTINCT users.ID
			FROM {$wpdb->users} AS users
			LEFT JOIN {$wpdb->usermeta} AS capabilities
				ON capabilities.user_id = users.ID AND capabilities.meta_key = %s
			LEFT JOIN {$wpdb->usermeta} AS last_order
				ON last_order.user_id = users.ID AND last_order.meta_key = %s
			LEFT JOIN {$wpdb->usermeta} AS order_count
				ON order_count.user_id = users.ID AND order_count.meta_key = %s
			WHERE users.ID > %d
				AND (capabilities.meta_value LIKE %s OR capabilities.meta_value LIKE %s
					OR last_order.umeta_id IS NOT NULL OR order_count.meta_value REGEXP '^[1-9][0-9]*$')
			ORDER BY users.ID ASC
			LIMIT %d";
		$prepared         = $wpdb->prepare(
			$sql,
				$capabilities_key,
				'_last_order',
				'_order_count',
				absint( $after_id ),
			'%"customer"%',
			'%"subscriber"%',
			max( 1, min( 500, (int) $limit ) )
		);
		return array_map( 'absint', (array) $wpdb->get_col( $prepared ) );
	}

	/**
	 * Should this request pay for a customer-export recovery scan?
	 *
	 * Two ways in only: the open counter says an export is still persisted, or
	 * this is a cron/admin request and the periodic safety recheck is due. A
	 * storefront or REST page render therefore never runs the `LIKE` scan — the
	 * counter is autoloaded, so even the check itself costs no query (#1206
	 * PERF-06). The safety recheck is what keeps recovery working if the counter
	 * ever drifts (concurrent exports, an option restored from a backup).
	 */
	private static function customer_export_recovery_due() {
		if ( (int) get_option( self::CUSTOMER_EXPORT_OPEN_OPTION, 0 ) > 0 ) {
			return true;
		}
		if ( ! ( wp_doing_cron() || is_admin() ) ) {
			return false;
		}
		$last = (int) get_option( self::CUSTOMER_EXPORT_RECHECK_OPTION, 0 );
		if ( $last > 0 && ( time() - $last ) < self::CUSTOMER_EXPORT_RECHECK_SECONDS ) {
			return false;
		}
		// Autoloaded on purpose: the next request must not pay a query to read it.
		update_option( self::CUSTOMER_EXPORT_RECHECK_OPTION, time(), true );
		return true;
	}

	/** Mark one persisted customer export as open so bootstrap recovery keeps watching it. */
	private static function mark_customer_export_open() {
		update_option( self::CUSTOMER_EXPORT_OPEN_OPTION, (int) get_option( self::CUSTOMER_EXPORT_OPEN_OPTION, 0 ) + 1, true );
	}

	/** Mark one persisted customer export as finished, so quiet stores stop scanning. */
	private static function mark_customer_export_closed() {
		$open = (int) get_option( self::CUSTOMER_EXPORT_OPEN_OPTION, 0 ) - 1;
		if ( $open > 0 ) {
			update_option( self::CUSTOMER_EXPORT_OPEN_OPTION, $open, true );
			return;
		}
		delete_option( self::CUSTOMER_EXPORT_OPEN_OPTION );
		// The last open export of a manual «بازخوانی مشتریان» just finished.
		self::finish_active_manual_job( 'customers', array( 'exports' => 0 ) );
	}

	/** Schedule one resumable slice without creating duplicate cron events. */
	private static function schedule_customer_export_continuation( $sync_id ) {
		$hook = 'pos_connector_customer_export_continue';
		$args = array( (string) $sync_id );
		if ( ! wp_next_scheduled( $hook, $args ) ) {
			$scheduled = wp_schedule_single_event( time() + 15, $hook, $args );
			if ( false === $scheduled ) {
				POS_Connector_Log::error( 'export', 'customer_export_continuation_schedule_failed' );
			}
		}
	}

	/** Re-arm persisted exports after a pause or a missed WP-Cron invocation. */
	private static function schedule_pending_customer_exports() {
		global $wpdb;
		$prefix       = 'pos_connector_customer_export_';
		$option_names = $wpdb->get_col(
			$wpdb->prepare(
				"SELECT option_name FROM {$wpdb->options} WHERE option_name LIKE %s",
				$wpdb->esc_like( $prefix ) . '%'
			)
		);
		$open = 0;
		foreach ( (array) $option_names as $option_name ) {
			$sync_id = substr( (string) $option_name, strlen( $prefix ) );
			if ( preg_match( '/\A[a-f0-9-]{36}\z/i', $sync_id ) ) {
				$open++;
				self::schedule_customer_export_continuation( $sync_id );
			}
		}
		// The scan is the source of truth for the counter: an export whose state
		// row is gone is not open any more, whatever the counter believed.
		if ( $open > 0 ) {
			update_option( self::CUSTOMER_EXPORT_OPEN_OPTION, $open, true );
		} else {
			delete_option( self::CUSTOMER_EXPORT_OPEN_OPTION );
		}
	}

	/** Continue a persisted export from its keyset cursor. */
	public static function continue_customer_export( $sync_id ) {
		$sync_id = (string) $sync_id;
		if ( ! preg_match( '/\A[a-f0-9-]{36}\z/i', $sync_id ) || ! is_array( get_option( self::customer_export_state_key( $sync_id ), false ) ) ) {
			return;
		}
		$settings = pos_connector_settings();
		if ( empty( $settings['enabled'] ) || empty( $settings['sync_customers'] ) ) {
			return;
		}
		$gate = self::gate();
		if ( true !== $gate['state'] ) {
			return;
		}
		self::export_customers( $sync_id );
		self::run( $gate );
	}

	/**
	 * Export customer snapshots in bounded, resumable batches. Every customer
	 * event is keyed by run id plus remote id, while the completion marker is
	 * queued only after the keyset cursor reaches the end of the population.
	 */
	public static function export_customers( $sync_id = null ) {
		if ( null === $sync_id || '' === $sync_id ) {
			self::schedule_pending_customer_exports();
			$sync_id  = wp_generate_uuid4();
			$state_key = self::customer_export_state_key( $sync_id );
			$state     = array(
				'cursor'          => 0,
				'expected_count'  => 0,
				'queue_failures'  => 0,
			);
			if ( ! add_option( $state_key, $state, '', 'no' ) ) {
				POS_Connector_Log::error( 'export', 'customer_export_state_create_failed' );
				return 0;
			}
			self::mark_customer_export_open();
		} else {
			$sync_id = (string) $sync_id;
			if ( ! preg_match( '/\A[a-f0-9-]{36}\z/i', $sync_id ) ) {
				return 0;
			}
			$state_key = self::customer_export_state_key( $sync_id );
			$state     = get_option( $state_key, false );
			if ( ! is_array( $state ) ) {
				return 0;
			}
		}

		$batch_size = 250;
		$user_ids   = self::customer_export_user_ids_after( isset( $state['cursor'] ) ? $state['cursor'] : 0, $batch_size );
		if ( empty( $user_ids ) ) {
			$expected_count = max( 0, (int) $state['expected_count'] );
			$marker_id      = POS_Connector_Queue::enqueue(
				'customers.sync_completed',
				$sync_id,
				array(
					'id'       => $sync_id,
					'sync_id'  => $sync_id,
					'type'     => 'customers',
					'count'    => $expected_count,
				)
			);
			if ( ! $marker_id ) {
				POS_Connector_Log::error( 'export', 'customer_export_marker_enqueue_failed' );
				self::schedule_customer_export_continuation( $sync_id );
				return $expected_count;
			}
			delete_option( $state_key );
			self::mark_customer_export_closed();
			POS_Connector_Log::info(
				'export',
				sprintf(
					'%d مشتری در صف ارسال قرار گرفت؛ %d خطای صف.',
					$expected_count,
					max( 0, (int) $state['queue_failures'] )
				)
			);
			return $expected_count;
		}

		foreach ( $user_ids as $user_id ) {
			$customer = new WC_Customer( $user_id );
			if ( $customer->get_id() ) {
				$payload                          = self::customer_payload( $customer );
				$payload['__pos_customer_sync_id'] = $sync_id;
				$queue_id                         = $sync_id . ':' . $customer->get_id();
					$queued                           = POS_Connector_Queue::enqueue( 'customer.updated', $queue_id, $payload );
					if ( ! $queued ) {
						++$state['queue_failures'];
						if ( ! update_option( $state_key, $state, false ) ) {
							POS_Connector_Log::error( 'export', 'customer_export_failure_state_persist_failed' );
						}
						POS_Connector_Log::error( 'export', 'customer_export_row_enqueue_failed' );
						self::schedule_customer_export_continuation( $sync_id );
						return max( 0, (int) $state['expected_count'] );
					}
					++$state['expected_count'];
				}

				// Persist cursor and counts together. If the request dies before this
				// write, the same customer is retried with the same run-specific key.
				$state['cursor'] = (int) $user_id;
				if ( ! update_option( $state_key, $state, false ) ) {
				POS_Connector_Log::error( 'export', 'customer_export_cursor_persist_failed' );
				self::schedule_customer_export_continuation( $sync_id );
				return max( 0, (int) $state['expected_count'] );
			}
		}

		self::schedule_customer_export_continuation( $sync_id );
		POS_Connector_Log::info(
			'export',
			sprintf( 'مجموعهٔ مشتریان در حال ارسال است؛ %d از %d snapshot ثبت شد.', count( $user_ids ), (int) $state['expected_count'] )
		);
		return max( 0, (int) $state['expected_count'] );
	}

	/**
	 * Queue every post, page and media attachment as a content event — the
	 * «همگام‌سازی محتوا» action, and the answer the app's `content_export`
	 * job. Mirrors export_products: keyset batches of 100, every type the manager
	 * shows, queued rather than posted so the events inherit the batch/retry
	 * path.
	 */
	public static function export_content() {
		$types   = array( 'post', 'page' );
		$count   = 0;
		$state   = POS_Connector_Export_Cursor::resume( 'content', array( 'kind' => 'content' ) );
		$resumed = null !== $state;
		if ( $resumed ) {
			// The same snapshot continues, so the completion marker still lands
			// behind every row of the run that started it (#1206).
			$sync_id = (string) $state['sync_id'];
		} else {
			$sync_id = wp_generate_uuid4();
			// Issue #941: attachments travel as one verified media snapshot, not
			// as content pages — and only once per snapshot, not on every slice.
			self::export_media_snapshot();
		}

		$type_index = 0;
		$cursor     = 0;
		if ( $resumed ) {
			$found = array_search( (string) $state['type'], $types, true );
			if ( false !== $found ) {
				$type_index = (int) $found;
				$cursor     = (int) $state['cursor'];
			}
		}

		$started = microtime( true );
		for ( $index = $type_index; $index < count( $types ); $index++ ) {
			$type    = $types[ $index ];
			$batches = 0;
			while ( true ) {
				self::$export_id_cursor = $cursor;
				add_filter( 'posts_where', array( __CLASS__, 'export_id_cursor_where' ) );
				$posts = get_posts(
					array(
						'post_type'      => $type,
						'post_status'    => array( 'publish', 'draft', 'pending', 'private', 'future', 'trash' ),
						'posts_per_page' => 100,
						'orderby'        => 'ID',
						'order'          => 'ASC',
						'no_found_rows'  => true,
					)
				);
				remove_filter( 'posts_where', array( __CLASS__, 'export_id_cursor_where' ) );
				foreach ( $posts as $post ) {
					$cursor = max( $cursor, (int) $post->ID );
					if ( wp_is_post_revision( $post ) || 'auto-draft' === $post->post_status ) {
						continue;
					}
					$content_payload                 = self::content_payload( $post );
					$content_payload['_snapshot_id'] = $sync_id;
					POS_Connector_Queue::enqueue(
						'content.updated',
						$type . ':' . $post->ID,
						$content_payload
					);
					++$count;
				}
				++$batches;
				if ( count( $posts ) < 100 ) {
					break; // This type is drained.
				}
				if ( $batches >= 500 || ( microtime( true ) - $started ) >= self::EXPORT_TIME_BUDGET_SECONDS ) {
					// The run is out of budget, not out of content. Remember the
					// exact row so the next run continues instead of re-reading
					// the same head and never reaching the tail (#1206).
					POS_Connector_Export_Cursor::set(
						'content',
						array(
							'kind'    => 'content',
							'sync_id' => $sync_id,
							'type'    => $type,
							'cursor'  => $cursor,
						)
					);
					POS_Connector_Log::info(
						'export',
						sprintf( 'سقف این اجرا پر شد؛ %d محتوا در صف قرار گرفت و اجرای بعدی از همان نقطه ادامه می‌دهد.', $count )
					);
					self::schedule_content_export_continuation();
					return $count;
				}
			}
		}

		POS_Connector_Export_Cursor::clear( 'content' );
		self::finish_active_manual_job( 'content', array( 'content' => (int) $count ) );
		// This marker is queued after every exported row. The outbound queue is
		// FIFO, so the app only advances its content watermark after the whole
		// snapshot in front of this marker has been accepted.
		POS_Connector_Queue::enqueue(
			'content.sync_completed',
			$sync_id,
			array(
				'id'           => $sync_id,
				'type'         => 'content',
				'count'        => $count,
				'_snapshot_id' => $sync_id,
			)
		);
		POS_Connector_Log::info( 'export', sprintf( '%d محتوای وردپرس در صف ارسال قرار گرفت.', $count ) );
		return $count;
	}

	/**
	 * Start (or resume) the media snapshot and run one bounded slice of it.
	 *
	 * Issue #941's contract is unchanged: attachments travel as one verified
	 * generation keyed by a snapshot id, attachments created beyond the
	 * captured upper id belong to a later generation, and no completion marker
	 * is emitted after any queue error — the app proves completeness from
	 * contiguous unique ordinals, never from the marker alone.
	 *
	 * What changed is how much of that happens in one request (#1206 PERF-05).
	 * One invocation now reads for at most MEDIA_SNAPSHOT_BUDGET_SECONDS, and
	 * the cursor is persisted *after every round*, so a resumed walk continues
	 * past the last stored id instead of re-walking the head with new ordinals.
	 */
	private static function export_media_snapshot() {
		$state = self::resume_media_snapshot();
		if ( null === $state ) {
			$state = self::start_media_snapshot();
		}
		self::run_media_snapshot_slice( $state );
	}

	/** The stored generation, while it is still worth resuming. */
	private static function resume_media_snapshot() {
		$state = POS_Connector_Export_Cursor::resume( self::MEDIA_SNAPSHOT_KIND, array() );
		if ( null === $state || empty( $state['snapshot_id'] ) || empty( $state['boundary'] ) ) {
			return null;
		}
		return $state;
	}

	/** Open a new generation: its id and boundary are fixed for the whole walk. */
	private static function start_media_snapshot() {
		global $wpdb;
		if ( ! POS_Connector_Queue::maybe_install() ) throw new Exception( 'media_queue_unavailable' );
		foreach ( array( $wpdb->posts, $wpdb->postmeta, $wpdb->options, POS_Connector_Queue::table_name() ) as $table ) {
			if ( 'innodb' !== strtolower( (string) $wpdb->get_var( $wpdb->prepare( 'SELECT ENGINE FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = %s', $table ) ) ) ) throw new Exception( 'media_requires_innodb' );
		}
		$state = array(
			'snapshot_id' => wp_generate_uuid4(),
			'boundary'    => self::next_content_revision(),
			'upper'       => (int) $wpdb->get_var( "SELECT COALESCE(MAX(ID), 0) FROM {$wpdb->posts} WHERE post_type = 'attachment'" ),
			'cursor'      => 0,
			'count'       => 0,
			'failures'    => 0,
		);
		POS_Connector_Export_Cursor::set( self::MEDIA_SNAPSHOT_KIND, $state );
		return $state;
	}

	/**
	 * Walk rounds until the generation ends or the time budget is spent.
	 *
	 * The cursor and the ordinal counter are persisted together after each
	 * round, which is what keeps the app's contiguous-ordinal proof intact: a
	 * resumed slice starts on the id after the last stored one, so no attachment
	 * is ever sent twice under two different ordinals.
	 */
	private static function run_media_snapshot_slice( array $state ) {
		global $wpdb;
		$started = microtime( true );
		while ( true ) {
			$ids = $wpdb->get_col(
				$wpdb->prepare(
					"SELECT ID FROM {$wpdb->posts} WHERE post_type = 'attachment' AND post_status <> 'auto-draft' AND ID > %d AND ID <= %d ORDER BY ID ASC LIMIT %d",
					(int) $state['cursor'],
					(int) $state['upper'],
					self::MEDIA_SNAPSHOT_PAGE
				)
			);
			if ( $wpdb->last_error ) throw new Exception( 'media_snapshot_query_failed' );
			foreach ( $ids as $post_id ) {
				self::export_one_attachment( (int) $post_id, $state );
			}
			POS_Connector_Export_Cursor::set( self::MEDIA_SNAPSHOT_KIND, $state );
			if ( count( $ids ) < self::MEDIA_SNAPSHOT_PAGE ) {
				self::finish_media_snapshot( $state );
				return;
			}
			if ( ( microtime( true ) - $started ) >= self::MEDIA_SNAPSHOT_BUDGET_SECONDS ) {
				self::schedule_media_snapshot_continuation( (string) $state['snapshot_id'] );
				return;
			}
		}
	}

	/**
	 * One attachment: read it and allocate its revision under the same locks.
	 *
	 * A stale WP object cache must never receive a revision newer than a
	 * concurrently committed edit and overwrite it.
	 */
	private static function export_one_attachment( $post_id, array &$state ) {
		global $wpdb;
		if ( (int) $state['count'] >= self::MEDIA_SNAPSHOT_MAX_ROWS ) throw new Exception( 'media_snapshot_limit' );
		$lock = self::media_payload_lock( $post_id );
		if ( '1' !== (string) $wpdb->get_var( $wpdb->prepare( 'SELECT GET_LOCK(%s, 5)', $lock ) ) ) throw new Exception( 'media_payload_busy' );
		try {
			if ( false === $wpdb->query( 'START TRANSACTION' ) ) throw new Exception( 'media_snapshot_transaction_failed' );
			$wpdb->get_var( $wpdb->prepare( "SELECT ID FROM {$wpdb->posts} WHERE ID = %d FOR UPDATE", $post_id ) );
			$wpdb->get_col( $wpdb->prepare( "SELECT meta_id FROM {$wpdb->postmeta} WHERE post_id = %d FOR UPDATE", $post_id ) );
			if ( $wpdb->last_error ) throw new Exception( 'media_snapshot_lock_failed' );
			clean_post_cache( $post_id );
			$post = get_post( $post_id );
			if ( ! $post ) {
				$wpdb->query( 'ROLLBACK' );
				// Deleted between the page query and this row: step over it so
				// the walk cannot stall on an id that no longer exists.
				$state['cursor'] = (int) $post_id;
				return;
			}
			$payload = self::content_payload( $post );
			$payload['snapshot'] = array(
				'id'       => (string) $state['snapshot_id'],
				'boundary' => (string) $state['boundary'],
				'index'    => (int) $state['count'] + 1,
			);
			// Generation-specific keys cannot coalesce with live events.
			if ( ! POS_Connector_Queue::enqueue( 'content.updated', 'snapshot:' . $state['snapshot_id'] . ':' . $post_id, $payload ) ) throw new Exception( 'media_snapshot_enqueue_failed' );
			if ( false === $wpdb->query( 'COMMIT' ) ) throw new Exception( 'media_snapshot_commit_failed' );
			$state['cursor'] = (int) $post_id;
			++$state['count'];
		} catch ( \Throwable $error ) {
			$wpdb->query( 'ROLLBACK' );
			clean_post_cache( $post_id );
			throw $error;
		} finally {
			$wpdb->get_var( $wpdb->prepare( 'SELECT RELEASE_LOCK(%s)', $lock ) );
		}
	}

	/** The walk ended: one marker behind every row, then forget the generation. */
	private static function finish_media_snapshot( array $state ) {
		$snapshot_id = (string) $state['snapshot_id'];
		$count       = (int) $state['count'];
		if ( ! POS_Connector_Queue::enqueue(
			'content.media_snapshot_completed',
			$snapshot_id,
			array(
				'snapshot' => array(
					'id'       => $snapshot_id,
					'boundary' => (string) $state['boundary'],
					'count'    => $count,
				),
			)
		) ) {
			throw new Exception( 'media_snapshot_enqueue_failed' );
		}
		POS_Connector_Export_Cursor::clear( self::MEDIA_SNAPSHOT_KIND );
		POS_Connector_Log::info(
			'export',
			sprintf( '%d پیوست در یک نسل تصویر رسانه در صف ارسال قرار گرفت.', $count )
		);
	}

	/** Run the next slice, if this generation is still the open one. */
	public static function continue_media_snapshot( $snapshot_id ) {
		$snapshot_id = (string) $snapshot_id;
		$state       = self::resume_media_snapshot();
		if ( null === $state || (string) $state['snapshot_id'] !== $snapshot_id ) {
			return;
		}
		$settings = pos_connector_settings();
		if ( empty( $settings['enabled'] ) ) {
			return;
		}
		$gate = self::gate();
		if ( true !== $gate['state'] ) {
			// Paused or unreachable: the cursor stays, and the fast lane puts
			// this event back on its next tick.
			return;
		}
		try {
			self::run_media_snapshot_slice( $state );
		} catch ( \Throwable $error ) {
			$state['failures'] = (int) ( isset( $state['failures'] ) ? $state['failures'] : 0 ) + 1;
			POS_Connector_Log::error(
				'export',
				sprintf( 'نوبت تصویر رسانه شکست خورد (%s)؛ تلاش %d.', $error->getMessage(), (int) $state['failures'] )
			);
			if ( (int) $state['failures'] >= self::MEDIA_SNAPSHOT_MAX_FAILURES ) {
				// A store whose media cannot be walked must not keep a stuck
				// generation alive: the next content sweep opens a fresh one,
				// exactly as this code did when the whole walk threw.
				POS_Connector_Export_Cursor::clear( self::MEDIA_SNAPSHOT_KIND );
				return;
			}
			POS_Connector_Export_Cursor::set( self::MEDIA_SNAPSHOT_KIND, $state );
			self::schedule_media_snapshot_continuation( $snapshot_id, 60 );
			return;
		}
		self::run( $gate );
	}

	/** One single event per generation; never two. */
	private static function schedule_media_snapshot_continuation( $snapshot_id, $delay = self::MEDIA_SNAPSHOT_DELAY ) {
		$args = array( (string) $snapshot_id );
		if ( wp_next_scheduled( self::MEDIA_SNAPSHOT_HOOK, $args ) ) {
			return;
		}
		if ( false === wp_schedule_single_event( time() + max( 1, (int) $delay ), self::MEDIA_SNAPSHOT_HOOK, $args ) ) {
			POS_Connector_Log::error( 'export', 'media_snapshot_continuation_schedule_failed' );
		}
	}

	/** The fast lane puts back a media continuation that was never scheduled. */
	private static function schedule_pending_media_snapshot() {
		$state = self::resume_media_snapshot();
		if ( null === $state ) {
			return;
		}
		self::schedule_media_snapshot_continuation( (string) $state['snapshot_id'] );
	}

	/** The customer sweep: re-queue the whole customer book. */
	public static function run_resync_customers() {
		$settings = pos_connector_settings();
		if ( empty( $settings['enabled'] ) || empty( $settings['sync_customers'] ) ) {
			return null;
		}
		$gate = self::gate();
		if ( true !== $gate['state'] ) {
			return null;
		}
		$settings = pos_connector_settings();
		if ( empty( $settings['sync_customers'] ) ) {
			return null;
		}
		self::export_customers();
		pos_connector_update_settings( array( 'last_customers_sweep_at' => current_time( 'mysql', true ) ) );
		return self::run( $gate );
	}

	/** The content sweep: re-queue posts, pages and media. */
	public static function run_resync_content() {
		$settings = pos_connector_settings();
		if ( empty( $settings['enabled'] ) ) {
			return null;
		}
		$gate = self::gate();
		if ( true !== $gate['state'] ) {
			return null;
		}
		self::export_content();
		pos_connector_update_settings( array( 'last_content_sweep_at' => current_time( 'mysql', true ) ) );
		return self::run( $gate );
	}
}
