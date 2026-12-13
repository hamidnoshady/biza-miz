<?php
/**
 * Top-level WordPress admin for the Bizamiz connector.
 *
 * The old implementation lived as one WooCommerce submenu page. This class owns
 * the top-level IA and renders focused sections while class-pos-settings.php
 * keeps the nonce-protected action handlers for backwards compatibility.
 *
 * The 2026-12 pass (#1206 UX-01/03/04/05/07) turns the landing page from a
 * wall of technical cards into a compact operational console: one connection
 * header, five scannable status cards, one current action, per-domain state
 * and a queue/diagnostics screen that stays bounded. Everything it says is
 * derived from evidence the plugin already records — a started cron cycle, a
 * verified phase list, a live export cursor, a row in the local queue — and
 * anything without evidence is labelled «نامشخص» instead of guessed.
 */

defined( 'ABSPATH' ) || exit;

class POS_Connector_Admin {

	const MENU_SLUG = 'pos-connector';

	public static function init() {
		add_action( 'admin_menu', array( __CLASS__, 'register_menu' ) );
		add_action( 'admin_enqueue_scripts', array( __CLASS__, 'enqueue_assets' ) );
	}

	private static function sections() {
		return array(
			'dashboard'       => array( 'slug' => self::MENU_SLUG,                  'label' => __( 'وضعیت', 'pos-accounting-connector' ) ),
			'connection'      => array( 'slug' => 'pos-connector-connection',       'label' => __( 'اتصال', 'pos-accounting-connector' ) ),
			'synchronization' => array( 'slug' => 'pos-connector-synchronization',  'label' => __( 'همگام‌سازی', 'pos-accounting-connector' ) ),
			'queue'           => array( 'slug' => 'pos-connector-queue',            'label' => __( 'صف و خطاها', 'pos-accounting-connector' ) ),
			'torob'           => array( 'slug' => 'pos-connector-torob',            'label' => __( 'ترب', 'pos-accounting-connector' ) ),
			'diagnostics'     => array( 'slug' => 'pos-connector-diagnostics',      'label' => __( 'عیب‌یابی', 'pos-accounting-connector' ) ),
			'updates'         => array( 'slug' => 'pos-connector-updates',          'label' => __( 'به‌روزرسانی', 'pos-accounting-connector' ) ),
		);
	}

	/** Every screen's page slug — what a handler may send the user back to. */
	public static function page_slugs() {
		return array_values( wp_list_pluck( self::sections(), 'slug' ) );
	}

	public static function register_menu() {
		$capability = pos_connector_admin_capability();
		add_menu_page(
			pos_connector_brand() . ' — ' . __( 'اتصال فروشگاه', 'pos-accounting-connector' ),
			pos_connector_brand(),
			$capability,
			self::MENU_SLUG,
			array( __CLASS__, 'render' ),
			'dashicons-store',
			56
		);
		foreach ( self::sections() as $section ) {
			add_submenu_page(
				self::MENU_SLUG,
				$section['label'],
				$section['label'],
				$capability,
				$section['slug'],
				array( __CLASS__, 'render' )
			);
		}
	}

	public static function enqueue_assets( $hook ) {
		if ( false === strpos( (string) $hook, 'pos-connector' ) ) {
			return;
		}
		wp_enqueue_style(
			'pos-connector-admin',
			plugins_url( 'assets/admin.css', POS_CONNECTOR_FILE ),
			array(),
			POS_CONNECTOR_VERSION
		);
		wp_enqueue_script(
			'pos-connector-admin',
			plugins_url( 'assets/admin.js', POS_CONNECTOR_FILE ),
			array(),
			POS_CONNECTOR_VERSION,
			true
		);
	}

	private static function current_section() {
		$page = isset( $_GET['page'] ) ? sanitize_key( wp_unslash( $_GET['page'] ) ) : self::MENU_SLUG;
		foreach ( self::sections() as $key => $section ) {
			if ( $section['slug'] === $page ) {
				return $key;
			}
		}
		return 'dashboard';
	}

	private static function status_badge( $label, $tone = 'neutral' ) {
		return '<span class="pos-badge pos-badge--' . esc_attr( $tone ) . '">' . esc_html( $label ) . '</span>';
	}

	/**
	 * A stored UTC stamp as the operator should read it (#1206 UX-02):
	 * Jalali date, site-local clock and relative age — never a raw
	 * `Y-m-d H:i:s` in a timezone nobody on this screen thinks in.
	 *
	 * The exact UTC value remains in `wp pos-connector doctor --json` for
	 * support correlation; this screen answers «is the store syncing?» and
	 * «۱۱ آبان ۱۴۰۵، ۱۷:۴۵ (۳ دقیقه پیش)» does that without arithmetic. An
	 * unreadable stored value passes through unchanged: showing the odd
	 * string is more honest than inventing a time.
	 */
	private static function format_time( $value ) {
		if ( ! $value ) {
			return '—';
		}
		$ts = is_numeric( $value ) ? (int) $value : POS_Connector_Health::parse_utc( (string) $value );
		if ( ! $ts ) {
			$ts = strtotime( (string) $value );
		}
		if ( ! $ts ) {
			return (string) $value;
		}
		return self::format_timestamp( (int) $ts );
	}

	/** A Unix timestamp as a local, localized sentence. See format_time(). */
	private static function format_timestamp( $ts ) {
		$ts    = (int) $ts;
		$local = get_date_from_gmt( gmdate( 'Y-m-d H:i:s', $ts ), 'Y-m-d H:i' );
		if ( self::is_persian_locale() && 1 === preg_match( '/^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/', (string) $local, $m ) ) {
			$label = POS_Connector_Health::jalali_date_label( (int) $m[1], (int) $m[2], (int) $m[3] )
				. '، ' . $m[4] . ':' . $m[5];
		} else {
			$label = (string) $local;
		}
		$diff = time() - $ts;
		if ( $diff >= 0 && $diff <= 7 * DAY_IN_SECONDS ) {
			/* translators: %s: human-readable time difference, e.g. «۳ دقیقه» */
			$label .= ' (' . sprintf( __( '%s پیش', 'pos-accounting-connector' ), human_time_diff( $ts, time() ) ) . ')';
		} elseif ( $diff < 0 && -$diff <= 7 * DAY_IN_SECONDS ) {
			/* translators: %s: human-readable time difference, e.g. «۵ دقیقه» */
			$label .= ' (' . sprintf( __( '%s دیگر', 'pos-accounting-connector' ), human_time_diff( time(), $ts ) ) . ')';
		}
		return self::is_persian_locale() ? POS_Connector_Health::persian_digits( $label ) : $label;
	}

	/** Just the relative age, for a compact status card. */
	private static function format_age( $value ) {
		$ts = is_numeric( $value ) ? (int) $value : POS_Connector_Health::parse_utc( (string) $value );
		if ( ! $ts ) {
			return __( 'نامشخص', 'pos-accounting-connector' );
		}
		$label = time() >= $ts
			? sprintf(
				/* translators: %s: human-readable time difference, e.g. «۳ دقیقه» */
				__( '%s پیش', 'pos-accounting-connector' ),
				human_time_diff( $ts, time() )
			)
			: sprintf(
				/* translators: %s: human-readable time difference, e.g. «۵ دقیقه» */
				__( '%s دیگر', 'pos-accounting-connector' ),
				human_time_diff( time(), $ts )
			);
		return self::is_persian_locale() ? POS_Connector_Health::persian_digits( $label ) : $label;
	}

	private static function is_persian_locale() {
		if ( function_exists( 'pos_connector_is_persian' ) ) {
			return pos_connector_is_persian();
		}
		return function_exists( 'get_locale' ) && 0 === strpos( (string) get_locale(), 'fa' );
	}

	private static function notice_text( $key ) {
		$map = array(
			'saved'               => array( 'success', __( 'تنظیمات ذخیره شد.', 'pos-accounting-connector' ) ),
			'test_ok'             => array( 'success', __( 'ارتباط با سامانه برقرار است: آدرس، توکن، امضا و ساعت درست‌اند. این آزمایش زمان «آخرین همگام‌سازی» را تغییر نمی‌دهد.', 'pos-accounting-connector' ) ),
			'test_paused'         => array( 'warning', __( 'ارتباط برقرار است، اما اتصال در پنل بیزامیز متوقف شده است؛ تا از‌سرگیری آن، داده‌ای جابه‌جا نمی‌شود.', 'pos-accounting-connector' ) ),
			'test_clock_skew'     => array( 'warning', __( 'ارتباط برقرار است، اما ساعت این سرور با سامانه اختلاف دارد (ثانیه):', 'pos-accounting-connector' ) ),
			'test_stale_timestamp' => array( 'error', __( 'ساعت این سرور با سامانه اختلاف زیادی دارد و درخواست رد شد. ساعت و منطقهٔ زمانی سرور را تنظیم کنید. اختلاف (ثانیه):', 'pos-accounting-connector' ) ),
			'test_site_mismatch'  => array( 'error', __( 'آدرس این وب‌سایت با آدرسی که برای این اتصال در بیزامیز ثبت شده یکی نیست. آدرس ثبت‌شده:', 'pos-accounting-connector' ) ),
			'test_failed'         => array( 'error', __( 'آزمایش اتصال ناموفق بود:', 'pos-accounting-connector' ) ),
			'test_not_configured' => array( 'error', __( 'ابتدا آدرس سامانه و توکن اتصال را وارد کنید.', 'pos-accounting-connector' ) ),
			'sync_queued'         => array( 'success', __( 'همگام‌سازی سریع در صف اجرا قرار گرفت و در اولین اجرای کرون انجام می‌شود؛ نتیجه را در وضعیت ببینید.', 'pos-accounting-connector' ) ),
			'queue_failed'        => array( 'error', __( 'وردپرس نتوانست کار را زمان‌بندی کند. گزارش رویدادها و وضعیت کرون را بررسی کنید.', 'pos-accounting-connector' ) ),
			'disabled'            => array( 'warning', __( 'افزونه به صورت محلی غیرفعال است؛ عملیاتی انجام نشد.', 'pos-accounting-connector' ) ),
			'paused'              => array( 'warning', __( 'همگام‌سازی از سمت پنل بیزامیز متوقف است؛ داده‌ای جابه‌جا نمی‌شود. پس از از‌سرگیری، «اجرای سریع» را بزنید.', 'pos-accounting-connector' ) ),
			'woo_missing'         => array( 'error', __( 'ووکامرس فعال نیست؛ عملیات ووکامرس غیرفعال است.', 'pos-accounting-connector' ) ),
			'nothing_to_retry'    => array( 'info', __( 'رویداد ناموفقی برای تلاش دوباره وجود نداشت.', 'pos-accounting-connector' ) ),
			'nothing_selected'    => array( 'info', __( 'هیچ رویدادی انتخاب نشده بود.', 'pos-accounting-connector' ) ),
			'products_disabled'   => array( 'warning', __( 'همگام‌سازی محصولات از پنل سامانه غیرفعال است.', 'pos-accounting-connector' ) ),
			'orders_disabled'     => array( 'warning', __( 'همگام‌سازی سفارش‌ها از پنل سامانه غیرفعال است.', 'pos-accounting-connector' ) ),
			'customers_disabled'  => array( 'warning', __( 'همگام‌سازی مشتریان از پنل سامانه غیرفعال است.', 'pos-accounting-connector' ) ),
			'retried'             => array( 'success', __( 'رویدادهای ناموفق دوباره در صف قرار گرفتند.', 'pos-accounting-connector' ) ),
			'retried_selected'    => array( 'success', __( 'رویدادهای ناموفق انتخاب‌شده دوباره در صف قرار گرفتند.', 'pos-accounting-connector' ) ),
			'products_queued'     => array( 'success', __( 'بازخوانی کاتالوگ در صف اجرا قرار گرفت. در چند نوبت کرون انجام می‌شود؛ پیشرفت را در وضعیت ببینید.', 'pos-accounting-connector' ) ),
			'orders_queued'       => array( 'success', __( 'بازخوانی سفارش‌ها در صف اجرا قرار گرفت و در اولین اجرای کرون انجام می‌شود.', 'pos-accounting-connector' ) ),
			'customers_queued'    => array( 'success', __( 'بازخوانی مشتریان در صف اجرا قرار گرفت و در اولین اجرای کرون انجام می‌شود.', 'pos-accounting-connector' ) ),
			'content_queued'      => array( 'success', __( 'بازخوانی محتوا و رسانه در صف اجرا قرار گرفت و در اولین اجرای کرون انجام می‌شود.', 'pos-accounting-connector' ) ),
			'schedule_saved'      => array( 'success', __( 'زمان‌بندی ذخیره شد.', 'pos-accounting-connector' ) ),
			'update_available'    => array( 'warning', __( 'نسخهٔ جدید افزونه آمادهٔ نصب است.', 'pos-accounting-connector' ) ),
			'up_to_date'          => array( 'success', __( 'افزونه به‌روز است.', 'pos-accounting-connector' ) ),
			'update_check_failed' => array( 'error', __( 'بررسی به‌روزرسانی ناموفق بود:', 'pos-accounting-connector' ) ),
			// #1206 P0: queuing is not evidence, and the wording says so.
			'probe_queued'        => array( 'info', __( 'آزمایش کرون زمان‌بندی شد. این هنوز اثباتی نیست: اگر کرون اجرا شود، «اجراشده» و سپس «گزارش‌شده» در بخش عیب‌یابی نمایش داده می‌شود. زمان‌بندی بدون اجرا پس از ۱۰ دقیقه «منقضی» می‌شود.', 'pos-accounting-connector' ) ),
			'probe_queue_failed'  => array( 'error', __( 'وردپرس نتوانست رویداد آزمایش کرون را زمان‌بندی کند؛ خودِ زمان‌بندی مشکل دارد.', 'pos-accounting-connector' ) ),
		);
		return isset( $map[ $key ] ) ? $map[ $key ] : null;
	}

	/** The one-time detail a handler left for this user (see POS_Connector_Settings::flash_detail). */
	private static function take_notice_detail() {
		$key    = 'pos_connector_notice_detail_' . get_current_user_id();
		$detail = get_transient( $key );
		if ( false === $detail ) {
			return '';
		}
		delete_transient( $key );
		return (string) $detail;
	}

	private static function render_tabs( $current ) {
		echo '<nav class="pos-tabs" aria-label="' . esc_attr__( 'بخش‌های افزونه', 'pos-accounting-connector' ) . '">';
		foreach ( self::sections() as $key => $section ) {
			$url      = admin_url( 'admin.php?page=' . $section['slug'] );
			$is_active = $current === $key;
			echo '<a class="pos-tab ' . ( $is_active ? 'is-active' : '' ) . '" href="' . esc_url( $url ) . '"'
				. ( $is_active ? ' aria-current="page"' : '' ) . '>' . esc_html( $section['label'] ) . '</a>';
		}
		echo '</nav>';
	}

	/** A link back to one of our screens, with optional query state. */
	private static function page_url( $slug, array $args = array() ) {
		return add_query_arg( array_merge( array( 'page' => $slug ), $args ), admin_url( 'admin.php' ) );
	}

	/**
	 * Everything the landing page needs, read once (#1206 UX-07).
	 *
	 * The old page re-read settings, queue counts and the cron array in each
	 * card. This snapshot is the single source the cards, domain list and
	 * action panel share, so two cards cannot disagree about the same fact.
	 *
	 * @param array $settings pos_connector_settings().
	 * @param bool  $full     Read the queue/vouchers too. False on screens whose
	 *                        header only needs the scheduler signal — the same
	 *                        lazy-counts rule #1610 established (#1206 UX-07).
	 * @return array
	 */
	private static function status_snapshot( $settings, $full = true ) {
		$now        = time();
		$cron       = POS_Connector_Health::cron_state( $settings, $now );
		$counts     = array( 'pending' => 0, 'sent' => 0, 'failed' => 0 );
		$open       = array( 'pending' => 0, 'failed' => 0, 'deferred' => 0, 'oldestPendingAt' => null, 'oldestFailedAt' => null );
		$by_topic   = array();
		$queued     = array();
		$processing = array();
		$manual     = array();
		$next       = array( 'fast' => null, 'orders' => null, 'products' => null, 'customers' => null, 'content' => null );
		if ( $full ) {
			$counts     = POS_Connector_Queue::counts();
			$open       = POS_Connector_Queue::open_summary();
			$by_topic   = POS_Connector_Queue::open_counts_by_topic();
			$queued     = POS_Connector_Health::queued_manual_jobs( _get_cron_array(), POS_CONNECTOR_CRON_MANUAL_JOB );
			$processing = array();
			foreach ( array( 'products', 'orders', 'customers', 'content' ) as $kind ) {
				$live = POS_Connector_Sync::manual_job_processing( $kind );
				if ( null !== $live ) {
					$processing[ $kind ] = $live;
				}
			}
			$manual = POS_Connector_Sync::manual_jobs();
			// The header on Connection/Updates/Torob does not show a schedule,
			// so those screens pay for none of these reads (#1206 UX-07).
			$next = array(
				'fast'      => wp_next_scheduled( POS_CONNECTOR_CRON_HOOK ),
				'orders'    => wp_next_scheduled( POS_CONNECTOR_CRON_RESYNC_ORDERS ),
				'products'  => wp_next_scheduled( POS_CONNECTOR_CRON_RESYNC_PRODUCTS ),
				'customers' => wp_next_scheduled( POS_CONNECTOR_CRON_RESYNC_CUSTOMERS ),
				'content'   => wp_next_scheduled( POS_CONNECTOR_CRON_RESYNC_CONTENT ),
			);
		}
		return array(
			'now'         => $now,
			'partial'     => ! $full,
			'settings'    => $settings,
			'cron'        => $cron,
			'counts'      => $counts,
			'open'        => $open,
			'by_topic'    => $by_topic,
			'queued_jobs' => $queued,
			'processing'  => $processing,
			'manual_jobs' => $manual,
			'last_stats'  => is_array( $settings['last_run_stats'] ) ? $settings['last_run_stats'] : array(),
			'next'        => $next,
		);
	}

	/**
	 * The one word the header shows, and why (#1206 UX-01).
	 *
	 * The scheduler's own state is the spine. A healthy scheduler with a
	 * failed queue row is «نیازمند توجه», not «خراب» — the connection works,
	 * one event needs a person — and a store with no evidence is «نامشخص»,
	 * never a green badge.
	 *
	 * @param array $snapshot status_snapshot().
	 * @return array{state:string,label:string,tone:string}
	 */
	private static function overall_health( array $snapshot ) {
		$cron = $snapshot['cron'];
		if ( empty( $cron['configured'] ) ) {
			return array(
				'state' => 'unconfigured',
				'label' => __( 'متصل نشده', 'pos-accounting-connector' ),
				'tone'  => 'neutral',
			);
		}
		switch ( $cron['state'] ) {
			case 'paused':
				return array( 'state' => 'paused', 'label' => __( 'متوقف از سمت پنل', 'pos-accounting-connector' ), 'tone' => 'neutral' );
			case 'failed':
				return array( 'state' => 'failed', 'label' => __( 'خراب — زمان‌بند اجرا نمی‌شود', 'pos-accounting-connector' ), 'tone' => 'bad' );
			case 'delayed':
				return array( 'state' => 'delayed', 'label' => __( 'کند — اجرا دیر می‌شود', 'pos-accounting-connector' ), 'tone' => 'warn' );
			case 'test_only':
				return array( 'state' => 'test_only', 'label' => __( 'فقط آزمایش اتصال — کرون اثبات نشده', 'pos-accounting-connector' ), 'tone' => 'warn' );
			case 'unknown':
				return array( 'state' => 'unknown', 'label' => __( 'نامشخص — شواهد کرون نیست', 'pos-accounting-connector' ), 'tone' => 'neutral' );
		}
		$verdict = isset( $snapshot['settings']['last_cycle_verdict'] ) ? (string) $snapshot['settings']['last_cycle_verdict'] : '';
		$oldest_pending = POS_Connector_Health::parse_utc( isset( $snapshot['open']['oldestPendingAt'] ) ? (string) $snapshot['open']['oldestPendingAt'] : '' );
		$backlog_stalled = (int) $snapshot['open']['pending'] > 0
			&& $oldest_pending > 0
			&& ( time() - $oldest_pending ) > POS_Connector_Health::CRITICAL_AFTER_SECONDS;
		if ( (int) $snapshot['open']['failed'] > 0 || $backlog_stalled || in_array( $verdict, array( POS_Connector_Health::PHASE_FAILED, POS_Connector_Health::PHASE_PARTIAL ), true ) ) {
			return array( 'state' => 'attention', 'label' => __( 'نیازمند توجه', 'pos-accounting-connector' ), 'tone' => 'warn' );
		}
		if ( empty( $snapshot['settings']['last_sync_ok_at'] ) ) {
			// The scheduler started, but no cycle has been verified yet. Calling
			// that «سالم» is the same false green #1206 removed.
			return array( 'state' => 'unverified', 'label' => __( 'کرون سالم — دوره‌ای تأیید نشده', 'pos-accounting-connector' ), 'tone' => 'warn' );
		}
		return array(
			'state' => 'healthy',
			// A screen that did not read the queue says only what it read.
			'label' => ! empty( $snapshot['partial'] ) ? __( 'کرون سالم', 'pos-accounting-connector' ) : __( 'سالم', 'pos-accounting-connector' ),
			'tone'  => 'good',
		);
	}

	/**
	 * The current state of one manual job, from the live cursor first and the
	 * stored record second (#1206 UX-03).
	 *
	 * @param string $kind     sync|products|orders|customers|content.
	 * @param array  $snapshot status_snapshot().
	 * @return array{state:string,label:string,tone:string,record:array,live:array|null}
	 */
	private static function manual_job_state( $kind, array $snapshot ) {
		$record = isset( $snapshot['manual_jobs'][ $kind ] ) && is_array( $snapshot['manual_jobs'][ $kind ] ) ? $snapshot['manual_jobs'][ $kind ] : array();
		$live   = isset( $snapshot['processing'][ $kind ] ) ? $snapshot['processing'][ $kind ] : null;
		$base   = array( 'record' => $record, 'live' => $live );
		if ( in_array( $kind, $snapshot['queued_jobs'], true ) ) {
			return array_merge( $base, array( 'state' => 'queued', 'label' => __( 'در صف اجرای کرون', 'pos-accounting-connector' ), 'tone' => 'warn' ) );
		}
		if ( null !== $live ) {
			return array_merge( $base, array( 'state' => 'processing', 'label' => __( 'در حال پردازش', 'pos-accounting-connector' ), 'tone' => 'warn' ) );
		}
		$status = isset( $record['status'] ) ? (string) $record['status'] : '';
		if ( 'running' === $status ) {
			$started = isset( $record['started_at'] ) ? POS_Connector_Health::parse_utc( (string) $record['started_at'] ) : 0;
			if ( $started > 0 && ( time() - $started ) > POS_Connector_Health::RUN_LOCK_TTL_SECONDS ) {
				return array_merge( $base, array( 'state' => 'interrupted', 'label' => __( 'نیمه‌کاره ماند', 'pos-accounting-connector' ), 'tone' => 'bad' ) );
			}
			return array_merge( $base, array( 'state' => 'running', 'label' => __( 'در حال اجرا', 'pos-accounting-connector' ), 'tone' => 'warn' ) );
		}
		if ( 'processing' === $status ) {
			// The stored record says processing but no live cursor exists: the
			// walk finished, expired or was abandoned. Say so rather than claim
			// a completion nobody observed.
			return array_merge( $base, array( 'state' => 'stale', 'label' => __( 'وضعیت نامشخص — پردازش زنده دیده نمی‌شود', 'pos-accounting-connector' ), 'tone' => 'neutral' ) );
		}
		if ( 'queued' === $status ) {
			// A queued record whose cron event is gone: it may have run without
			// closing its record, or the event was lost. Either way it is not
			// evidence of progress, and it is not evidence of completion.
			return array_merge( $base, array( 'state' => 'queued_stale', 'label' => __( 'در صف ثبت شده اما رویداد کرون دیده نمی‌شود', 'pos-accounting-connector' ), 'tone' => 'warn' ) );
		}
		$map = array(
			'completed' => array( __( 'کامل شد', 'pos-accounting-connector' ), 'good' ),
			'partial'   => array( __( 'ناقص', 'pos-accounting-connector' ), 'warn' ),
			'failed'    => array( __( 'ناموفق', 'pos-accounting-connector' ), 'bad' ),
			'paused'    => array( __( 'متوقف از سمت پنل', 'pos-accounting-connector' ), 'neutral' ),
		);
		if ( isset( $map[ $status ] ) ) {
			return array_merge( $base, array( 'state' => $status, 'label' => $map[ $status ][0], 'tone' => $map[ $status ][1] ) );
		}
		return array_merge( $base, array( 'state' => 'none', 'label' => __( 'اجرا نشده', 'pos-accounting-connector' ), 'tone' => 'neutral' ) );
	}

	/** What the last job for a kind actually read or moved — never a fake total. */
	private static function job_progress_label( $kind, array $state ) {
		$live   = $state['live'];
		$record = $state['record'];
		if ( is_array( $live ) ) {
			$counts = isset( $live['counts'] ) && is_array( $live['counts'] ) ? $live['counts'] : array();
			$detail = isset( $live['detail'] ) && is_array( $live['detail'] ) ? $live['detail'] : array();
			switch ( $kind ) {
				case 'products':
					return sprintf(
						/* translators: 1: products read so far, 2: variations read so far */
						__( '%1$d محصول و %2$d تنوع تاکنون؛ سقف کل معلوم نیست.', 'pos-accounting-connector' ),
						isset( $counts['products'] ) ? (int) $counts['products'] : 0,
						isset( $counts['variations'] ) ? (int) $counts['variations'] : 0
					);
				case 'orders':
					return __( 'پیمایش سفارش‌ها از آخرین تغییر خوانده‌شده ادامه دارد.', 'pos-accounting-connector' );
				case 'customers':
					return sprintf(
						/* translators: %d: open customer exports */
						__( '%d خروجی مشتری در جریان است.', 'pos-accounting-connector' ),
						isset( $counts['exports'] ) ? (int) $counts['exports'] : 0
					);
				case 'content':
					$type   = isset( $detail['type'] ) ? (string) $detail['type'] : '';
					$labels = array(
						'post' => __( 'نوشته‌ها', 'pos-accounting-connector' ),
						'page' => __( 'برگه‌ها', 'pos-accounting-connector' ),
					);
					return sprintf(
						/* translators: 1: content type, 2: last id read */
						__( 'در حال خواندن %1$s از شناسه %2$d.', 'pos-accounting-connector' ),
						isset( $labels[ $type ] ) ? $labels[ $type ] : $type,
						isset( $detail['cursor'] ) ? (int) $detail['cursor'] : 0
					);
			}
		}
		$counts = isset( $record['counts'] ) && is_array( $record['counts'] ) ? $record['counts'] : array();
		if ( 'completed' === $state['state'] ) {
			switch ( $kind ) {
				case 'products':
					return sprintf(
						/* translators: 1: products queued, 2: variations queued */
						__( '%1$d محصول و %2$d تنوع در صف ارسال قرار گرفت.', 'pos-accounting-connector' ),
						isset( $counts['products'] ) ? (int) $counts['products'] : 0,
						isset( $counts['variations'] ) ? (int) $counts['variations'] : 0
					);
				case 'content':
					return sprintf(
						/* translators: %d: content rows queued */
						__( '%d محتوا در صف ارسال قرار گرفت.', 'pos-accounting-connector' ),
						isset( $counts['content'] ) ? (int) $counts['content'] : 0
					);
				case 'sync':
					return sprintf(
						/* translators: 1: events sent, 2: jobs applied */
						__( '%1$d ارسال و %2$d اعمال در آخرین دوره.', 'pos-accounting-connector' ),
						isset( $counts['pushed'] ) ? (int) $counts['pushed'] : 0,
						isset( $counts['applied'] ) ? (int) $counts['applied'] : 0
					);
			}
		}
		if ( in_array( $state['state'], array( 'failed', 'partial', 'interrupted' ), true ) && ! empty( $record['error'] ) ) {
			return (string) $record['error'];
		}
		return '';
	}

	/** The active tab marker, the compact header and the one-time handler notice. */
	public static function render() {
		if ( ! current_user_can( pos_connector_admin_capability() ) ) {
			wp_die( esc_html__( 'دسترسی مجاز نیست.', 'pos-accounting-connector' ) );
		}
		$section  = self::current_section();
		$settings = pos_connector_settings();
		$notice   = isset( $_GET['pos_notice'] ) ? self::notice_text( sanitize_key( wp_unslash( $_GET['pos_notice'] ) ) ) : null;
		// The detail a handler left for this user. It was read before it was
		// assigned, so every notice silently lost its explanation (#1206).
		$detail   = $notice ? self::take_notice_detail() : '';
		$full     = ! empty( $settings['base_url'] ) && ! empty( $settings['token'] )
			&& in_array( $section, array( 'dashboard', 'synchronization', 'queue', 'diagnostics' ), true );
		$snapshot = self::status_snapshot( $settings, $full );
		?>
		<div class="wrap pos-admin" dir="rtl">
			<?php self::render_header( $section, $settings, $snapshot ); ?>
			<?php self::render_tabs( $section ); ?>
			<?php if ( $notice ) : ?>
				<div class="notice notice-<?php echo esc_attr( $notice[0] ); ?>" role="status"><p><?php echo esc_html( $notice[1] . ( '' !== $detail ? ' ' . $detail : '' ) ); ?></p></div>
			<?php endif; ?>
			<?php if ( 'torob' === $section ) : ?>
				<?php POS_Connector_Torob::render_admin(); ?>
			<?php elseif ( empty( $settings['base_url'] ) || empty( $settings['token'] ) ) : ?>
				<?php self::render_wizard( $settings ); ?>
			<?php elseif ( 'dashboard' === $section ) : ?>
				<?php self::render_dashboard( $settings, $snapshot ); ?>
			<?php elseif ( 'connection' === $section ) : ?>
				<?php self::render_connection( $settings ); ?>
			<?php elseif ( 'synchronization' === $section ) : ?>
				<?php self::render_synchronization( $settings, $snapshot ); ?>
			<?php elseif ( 'queue' === $section ) : ?>
				<?php self::render_queue( $snapshot ); ?>
			<?php elseif ( 'diagnostics' === $section ) : ?>
				<?php self::render_diagnostics( $settings, $snapshot ); ?>
			<?php elseif ( 'updates' === $section ) : ?>
				<?php self::render_updates(); ?>
			<?php endif; ?>
		</div>
		<?php
	}

	/**
	 * Store → target, plugin version, overall health and last verified sync in
	 * one compact line (#1206 UX-01/02). The old hero spent a quarter of the
	 * first screen on a gradient and a paragraph; the operator's question is
	 * answered by the meta line and the badges.
	 */
	private static function render_header( $section, $settings, array $snapshot ) {
		$health  = self::overall_health( $snapshot );
		$sections = self::sections();
		$title   = isset( $sections[ $section ] ) ? $sections[ $section ]['label'] : __( 'وضعیت', 'pos-accounting-connector' );
		$target  = ! empty( $settings['base_url'] ) ? $settings['base_url'] : __( 'تعیین نشده', 'pos-accounting-connector' );
		?>
		<header class="pos-hero pos-hero--compact">
			<div class="pos-hero__main">
				<p class="pos-eyebrow"><?php echo esc_html( pos_connector_brand() . ' — ' . __( 'اتصال فروشگاه', 'pos-accounting-connector' ) ); ?></p>
				<h1><?php echo esc_html( $title ); ?></h1>
				<p class="pos-hero__meta">
					<span><?php esc_html_e( 'فروشگاه:', 'pos-accounting-connector' ); ?> <strong><?php echo esc_html( get_bloginfo( 'name' ) ); ?></strong></span>
					<span><?php esc_html_e( 'مقصد:', 'pos-accounting-connector' ); ?> <code dir="ltr"><?php echo esc_html( $target ); ?></code></span>
					<span><?php esc_html_e( 'نسخه:', 'pos-accounting-connector' ); ?> <?php echo esc_html( POS_CONNECTOR_VERSION ); ?></span>
					<span><?php esc_html_e( 'آخرین همگام‌سازی تأییدشده:', 'pos-accounting-connector' ); ?> <?php echo esc_html( self::format_time( $settings['last_sync_ok_at'] ) ); ?></span>
				</p>
			</div>
			<div class="pos-hero__status">
				<?php echo self::status_badge( $health['label'], $health['tone'] ); // phpcs:ignore WordPress.Security.EscapeOutput.OutputNotEscaped ?>
				<?php echo ! empty( $settings['enabled'] ) ? self::status_badge( __( 'فعال محلی', 'pos-accounting-connector' ), 'good' ) : self::status_badge( __( 'غیرفعال محلی', 'pos-accounting-connector' ), 'warn' ); // phpcs:ignore WordPress.Security.EscapeOutput.OutputNotEscaped ?>
				<?php echo pos_connector_woocommerce_active() ? self::status_badge( __( 'WooCommerce موجود', 'pos-accounting-connector' ), 'good' ) : self::status_badge( __( 'WooCommerce غیرفعال', 'pos-accounting-connector' ), 'bad' ); // phpcs:ignore WordPress.Security.EscapeOutput.OutputNotEscaped ?>
			</div>
		</header>
		<?php
	}

	/**
	 * The empty state: three steps, with the progress the plugin actually has
	 * (#1206 UX-01). No sync button is shown before the link exists.
	 */
	private static function render_wizard( $settings ) {
		$connected = ! empty( $settings['base_url'] ) && ! empty( $settings['token'] );
		$pinged    = ! empty( $settings['last_ping_ok_at'] );
		$cron      = ! empty( $settings['last_run_at'] );
		?>
		<section class="pos-panel pos-wizard">
			<h2><?php esc_html_e( 'راه‌اندازی اولیه', 'pos-accounting-connector' ); ?></h2>
			<p><?php esc_html_e( 'سه گام تا یک اتصال قابل اتکا. تا گام اول کامل نشود، دکمه‌های همگام‌سازی معنا ندارند.', 'pos-accounting-connector' ); ?></p>
			<ol class="pos-steps pos-steps--progress">
				<li class="<?php echo $connected ? 'is-done' : 'is-current'; ?>">
					<?php echo self::status_badge( $connected ? __( 'انجام شد', 'pos-accounting-connector' ) : __( 'گام ۱', 'pos-accounting-connector' ), $connected ? 'good' : 'warn' ); // phpcs:ignore WordPress.Security.EscapeOutput.OutputNotEscaped ?>
					<strong><?php esc_html_e( 'اتصال:', 'pos-accounting-connector' ); ?></strong>
					<?php esc_html_e( 'آدرس پنل بیزامیز و توکن wplink_… را ذخیره کنید.', 'pos-accounting-connector' ); ?>
				</li>
				<li class="<?php echo $pinged ? 'is-done' : ( $connected ? 'is-current' : '' ); ?>">
					<?php echo self::status_badge( $pinged ? __( 'انجام شد', 'pos-accounting-connector' ) : __( 'گام ۲', 'pos-accounting-connector' ), $pinged ? 'good' : 'neutral' ); // phpcs:ignore WordPress.Security.EscapeOutput.OutputNotEscaped ?>
					<strong><?php esc_html_e( 'آزمایش اتصال:', 'pos-accounting-connector' ); ?></strong>
					<?php esc_html_e( 'فقط پیوند را ثابت می‌کند، نه کرون را.', 'pos-accounting-connector' ); ?>
				</li>
				<li class="<?php echo $cron ? 'is-done' : ''; ?>">
					<?php echo self::status_badge( $cron ? __( 'انجام شد', 'pos-accounting-connector' ) : __( 'گام ۳', 'pos-accounting-connector' ), $cron ? 'good' : 'neutral' ); // phpcs:ignore WordPress.Security.EscapeOutput.OutputNotEscaped ?>
					<strong><?php esc_html_e( 'تأیید کرون:', 'pos-accounting-connector' ); ?></strong>
					<?php esc_html_e( 'با «تست کرون و مسیر همگام‌سازی» ثابت کنید زمان‌بند واقعی رویداد را اجرا می‌کند.', 'pos-accounting-connector' ); ?>
				</li>
			</ol>
			<?php self::render_connection_form( $settings, true ); ?>
		</section>
		<?php
	}

	private static function render_connection_form( $settings, $wizard = false ) {
		?>
		<form method="post" action="<?php echo esc_url( admin_url( 'admin-post.php' ) ); ?>" class="pos-form" data-pos-busy>
			<?php wp_nonce_field( 'pos_connector_save' ); ?>
			<input type="hidden" name="action" value="pos_connector_save" />
			<label>
				<span><?php esc_html_e( 'آدرس پنل بیزامیز (Platform URL)', 'pos-accounting-connector' ); ?></span>
				<input name="base_url" type="url" dir="ltr" class="regular-text" value="<?php echo esc_attr( $settings['base_url'] ); ?>" placeholder="https://app.example.com" />
			</label>
			<label>
				<span><?php esc_html_e( 'توکن اتصال wplink_…', 'pos-accounting-connector' ); ?></span>
				<input name="token" type="password" dir="ltr" class="regular-text" autocomplete="off" placeholder="<?php echo $settings['token'] ? esc_attr__( 'برای حفظ توکن فعلی خالی بگذارید', 'pos-accounting-connector' ) : 'wplink_…'; ?>" />
				<small><?php echo $settings['token'] ? esc_html__( 'توکن ذخیره شده و نمایش داده نمی‌شود.', 'pos-accounting-connector' ) : esc_html__( 'توکن فقط یک بار در پنل بیزامیز نمایش داده می‌شود.', 'pos-accounting-connector' ); ?></small>
			</label>
			<label class="pos-check">
				<input type="checkbox" name="enabled" value="1" <?php checked( ! empty( $settings['enabled'] ) ); ?> />
				<span><?php esc_html_e( 'فعال‌سازی محلی افزونه', 'pos-accounting-connector' ); ?></span>
			</label>
			<?php submit_button( $wizard ? __( 'ذخیره و ادامه', 'pos-accounting-connector' ) : __( 'ذخیره اتصال', 'pos-accounting-connector' ), 'primary', 'submit', false ); ?>
		</form>
		<?php if ( ! $wizard ) : ?>
			<form method="post" action="<?php echo esc_url( admin_url( 'admin-post.php' ) ); ?>" class="pos-inline-action" data-pos-busy>
				<?php wp_nonce_field( 'pos_connector_test' ); ?>
				<input type="hidden" name="action" value="pos_connector_test" />
				<?php submit_button( __( 'آزمایش اتصال از وردپرس', 'pos-accounting-connector' ), 'secondary', 'submit', false ); ?>
			</form>
		<?php endif; ?>
		<?php
	}

	private static function render_dashboard( $settings, array $snapshot ) {
		self::render_action_required( $snapshot );
		self::render_status_cards( $snapshot );
		self::render_domain_health( $snapshot );
		self::render_history( $snapshot );
		self::render_recent_invocations( 5 );
	}

	/**
	 * One panel for the current root cause (#1206 UX-01).
	 *
	 * The old screen showed a warning banner, a `last_error` notice and card
	 * values that could describe different moments. This chooses one cause,
	 * one sentence and at most two safe next steps, and leaves history for the
	 * history panel.
	 */
	private static function render_action_required( array $snapshot ) {
		$settings = $snapshot['settings'];
		$cron     = $snapshot['cron'];
		$action   = null;
		if ( empty( $settings['base_url'] ) || empty( $settings['token'] ) ) {
			$action = array(
				'title'  => __( 'اتصال کامل نشده است', 'pos-accounting-connector' ),
				'body'   => __( 'آدرس پنل و توکن wplink_… را در «اتصال» ذخیره کنید؛ تا آن زمان همگام‌سازی معنا ندارد.', 'pos-accounting-connector' ),
				'links'  => array( array( __( 'رفتن به اتصال', 'pos-accounting-connector' ), self::page_url( 'pos-connector-connection' ) ) ),
			);
		} elseif ( empty( $settings['enabled'] ) ) {
			$action = array(
				'title'  => __( 'افزونه به صورت محلی غیرفعال است', 'pos-accounting-connector' ),
				'body'   => __( 'اتصال برقرار است اما هیچ رویدادی جابه‌جا نمی‌شود. برای شروع، فعال‌سازی محلی را روشن کنید.', 'pos-accounting-connector' ),
				'links'  => array( array( __( 'رفتن به اتصال', 'pos-accounting-connector' ), self::page_url( 'pos-connector-connection' ) ) ),
			);
		} elseif ( 'paused' === $cron['state'] ) {
			$action = array(
				'title'  => __( 'اتصال در پنل بیزامیز متوقف است', 'pos-accounting-connector' ),
				'body'   => __( 'داده‌ای جابه‌جا نمی‌شود تا از سمت پنل از‌سرگیری شود. پس از آن «اجرای سریع» را بزنید.', 'pos-accounting-connector' ),
				'links'  => array( array( __( 'رفتن به همگام‌سازی', 'pos-accounting-connector' ), self::page_url( 'pos-connector-synchronization' ) ) ),
			);
		} elseif ( in_array( $cron['state'], array( 'failed', 'delayed', 'test_only', 'unknown' ), true ) ) {
			$action = array(
				'title'  => 'failed' === $cron['state']
					? __( 'زمان‌بند اجرا نمی‌شود', 'pos-accounting-connector' )
					: __( 'اجرای زمان‌بند اثبات نشده یا دیر است', 'pos-accounting-connector' ),
				'body'   => __( '«آزمایش اتصال» فقط آدرس و توکن را ثابت می‌کند. با «تست کرون» بررسی کنید که یک اجرای واقعی زمان‌بند رویداد را برداشته است.', 'pos-accounting-connector' ),
				'links'  => array(
					array( __( 'عیب‌یابی و تست کرون', 'pos-accounting-connector' ), self::page_url( 'pos-connector-diagnostics' ) ),
					array( __( 'همگام‌سازی', 'pos-accounting-connector' ), self::page_url( 'pos-connector-synchronization' ) ),
				),
			);
		} elseif ( (int) $snapshot['open']['failed'] > 0 ) {
			$oldest = $snapshot['open']['oldestFailedAt'] ? self::format_age( $snapshot['open']['oldestFailedAt'] ) : __( 'نامشخص', 'pos-accounting-connector' );
			$action = array(
				'title'  => __( 'رویدادهای ناموفق در صف هستند', 'pos-accounting-connector' ),
				'body'   => sprintf(
					/* translators: 1: failed count, 2: age of the oldest failed row */
					__( '%1$d رویداد ناموفق؛ قدیمی‌ترین %2$s. علت هر ردیف و تلاش دوبارهٔ انتخاب‌شده در «صف و خطاها» است.', 'pos-accounting-connector' ),
					(int) $snapshot['open']['failed'],
					$oldest
				),
				'links'  => array(
					array( __( 'مشاهدهٔ ناموفق‌ها', 'pos-accounting-connector' ), self::page_url( 'pos-connector-queue', array( 'pos_queue_status' => 'failed' ) ) ),
					array( __( 'عیب‌یابی', 'pos-accounting-connector' ), self::page_url( 'pos-connector-diagnostics' ) ),
				),
			);
		} elseif ( (int) $snapshot['open']['pending'] > 0
			&& POS_Connector_Health::parse_utc( isset( $snapshot['open']['oldestPendingAt'] ) ? (string) $snapshot['open']['oldestPendingAt'] : '' ) > 0
			&& ( time() - POS_Connector_Health::parse_utc( (string) $snapshot['open']['oldestPendingAt'] ) ) > POS_Connector_Health::CRITICAL_AFTER_SECONDS ) {
			$action = array(
				'title'  => __( 'صف از ارسال عقب افتاده است', 'pos-accounting-connector' ),
				'body'   => sprintf(
					/* translators: 1: pending count, 2: age of the oldest pending row */
					__( '%1$d رویداد در انتظار؛ قدیمی‌ترین %2$s. کرون سالم است اما صف خالی نشده — «اجرای سریع» را بزنید و اگر تکرار شد، عیب‌یابی را ببینید.', 'pos-accounting-connector' ),
					(int) $snapshot['open']['pending'],
					self::format_age( $snapshot['open']['oldestPendingAt'] )
				),
				'links'  => array(
					array( __( 'همگام‌سازی', 'pos-accounting-connector' ), self::page_url( 'pos-connector-synchronization' ) ),
					array( __( 'صف', 'pos-accounting-connector' ), self::page_url( 'pos-connector-queue' ) ),
				),
			);
		} elseif ( in_array( (string) $settings['last_cycle_verdict'], array( POS_Connector_Health::PHASE_FAILED, POS_Connector_Health::PHASE_PARTIAL ), true ) ) {
			$action = array(
				'title'  => __( 'دورهٔ همگام‌سازی کامل نشد', 'pos-accounting-connector' ),
				'body'   => ! empty( $settings['last_error'] ) ? (string) $settings['last_error'] : __( 'جزئیات فازها را در عیب‌یابی ببینید.', 'pos-accounting-connector' ),
				'links'  => array( array( __( 'عیب‌یابی', 'pos-accounting-connector' ), self::page_url( 'pos-connector-diagnostics' ) ) ),
			);
		} elseif ( ! empty( $settings['last_error'] ) ) {
			$action = array(
				'title'  => __( 'آخرین خطا', 'pos-accounting-connector' ),
				'body'   => (string) $settings['last_error'],
				'links'  => array( array( __( 'عیب‌یابی', 'pos-accounting-connector' ), self::page_url( 'pos-connector-diagnostics' ) ) ),
			);
		}
		if ( null === $action ) {
			return;
		}
		?>
		<section class="pos-panel pos-action-required" role="status" aria-live="polite">
			<h2><?php esc_html_e( 'نیاز به اقدام', 'pos-accounting-connector' ); ?></h2>
			<p><strong><?php echo esc_html( $action['title'] ); ?></strong> — <?php echo esc_html( $action['body'] ); ?></p>
			<div class="pos-actions">
				<?php foreach ( $action['links'] as $link ) : ?>
					<a class="button" href="<?php echo esc_url( $link[1] ); ?>"><?php echo esc_html( $link[0] ); ?></a>
				<?php endforeach; ?>
			</div>
		</section>
		<?php
	}

	/** Five cards: connection, scheduler, each direction, and the queue. */
	private static function render_status_cards( array $snapshot ) {
		$settings = $snapshot['settings'];
		$cron     = $snapshot['cron'];
		$open     = $snapshot['open'];
		$latency  = POS_Connector_Queue::delivery_latency();
		$stats    = $snapshot['last_stats'];
		$verified = ! empty( $settings['last_sync_ok_at'] );

		$cron_tone = 'neutral';
		if ( 'healthy' === $cron['state'] ) {
			$cron_tone = 'good';
		} elseif ( 'delayed' === $cron['state'] || 'test_only' === $cron['state'] ) {
			$cron_tone = 'warn';
		} elseif ( 'failed' === $cron['state'] ) {
			$cron_tone = 'bad';
		}

		$queue_tone = 'good';
		if ( (int) $open['failed'] > 0 ) {
			$queue_tone = 'bad';
		} elseif ( (int) $open['pending'] > 0 ) {
			$queue_tone = 'warn';
		}

		$wp_to_biza_tone = $queue_tone;
		$biza_to_wp_tone = $verified ? 'good' : 'neutral';
		if ( $verified && isset( $stats['applied'] ) && (int) $stats['applied'] === 0 ) {
			$biza_to_wp_tone = 'neutral';
		}

		echo '<div class="pos-status-grid">';
		self::status_card(
			'dashicons-admin-links',
			__( 'اتصال', 'pos-accounting-connector' ),
			! empty( $settings['enabled'] ) ? __( 'فعال', 'pos-accounting-connector' ) : __( 'غیرفعال محلی', 'pos-accounting-connector' ),
			! empty( $settings['enabled'] ) ? 'good' : 'warn',
			array(
				__( 'آخرین آزمایش اتصال', 'pos-accounting-connector' ) => self::format_time( $settings['last_ping_ok_at'] ),
				__( 'آدرس پنل', 'pos-accounting-connector' )         => $settings['base_url'],
			),
			self::page_url( 'pos-connector-connection' ),
			__( 'تنظیم اتصال', 'pos-accounting-connector' ),
			__( 'آزمایش اتصال فقط پیوند را ثابت می‌کند، نه کرون را.', 'pos-accounting-connector' )
		);
		self::status_card(
			'dashicons-clock',
			__( 'کرون سیستم', 'pos-accounting-connector' ),
			self::cron_state_label(),
			$cron_tone,
			array(
				__( 'دلیل', 'pos-accounting-connector' )             => self::cron_reason_label( $cron['reason'] ),
				__( 'آخرین شروع اجرا', 'pos-accounting-connector' ) => self::format_time( $settings['last_run_at'] ),
				__( 'آخرین پایان دوره', 'pos-accounting-connector' ) => self::format_time( $settings['last_run_completed_at'] ),
				__( 'اجرای سریع بعدی', 'pos-accounting-connector' )  => self::next_cron_label( POS_CONNECTOR_CRON_HOOK ),
			),
			self::page_url( 'pos-connector-diagnostics' ),
			__( 'تست و عیب‌یابی کرون', 'pos-accounting-connector' ),
			'paused' === $cron['state'] ? __( 'اتصال از سمت پنل متوقف است؛ هشدار کرون معنا ندارد.', 'pos-accounting-connector' ) : ''
		);
		self::status_card(
			'dashicons-upload',
			__( 'وردپرس ← بیزامیز', 'pos-accounting-connector' ),
			(int) $open['failed'] > 0 ? __( 'ناموفق', 'pos-accounting-connector' ) : ( (int) $open['pending'] > 0 ? __( 'در انتظار', 'pos-accounting-connector' ) : __( 'خالی', 'pos-accounting-connector' ) ),
			$wp_to_biza_tone,
			array(
				__( 'در انتظار', 'pos-accounting-connector' ) => (int) $open['pending'],
				__( 'در بک‌آف', 'pos-accounting-connector' ) => (int) $open['deferred'],
				__( 'ناموفق', 'pos-accounting-connector' )   => (int) $open['failed'],
				__( 'قدیمی‌ترین باز', 'pos-accounting-connector' ) => $open['oldestPendingAt'] ? self::format_age( $open['oldestPendingAt'] ) : '—',
				__( 'p95 اندازه‌گیری‌شده', 'pos-accounting-connector' ) => is_array( $latency )
					? sprintf(
						/* translators: 1: p95 seconds, 2: sample count */
						__( '%1$d ثانیه (از %2$d نمونه)', 'pos-accounting-connector' ),
						(int) $latency['p95Seconds'],
						(int) $latency['samples']
					)
					: __( 'اندازه‌گیری نشده', 'pos-accounting-connector' ),
			),
			self::page_url( 'pos-connector-queue' ),
			__( 'صف و خطاها', 'pos-accounting-connector' )
		);
		self::status_card(
			'dashicons-download',
			__( 'بیزامیز ← وردپرس', 'pos-accounting-connector' ),
			$verified ? __( 'دورهٔ تأییدشده', 'pos-accounting-connector' ) : __( 'نامشخص', 'pos-accounting-connector' ),
			$biza_to_wp_tone,
			array(
				__( 'اعمال‌شده در آخرین دوره', 'pos-accounting-connector' ) => isset( $stats['applied'] ) ? (int) $stats['applied'] : __( 'نامشخص', 'pos-accounting-connector' ),
				__( 'آخرین دادهٔ اعمال‌شده', 'pos-accounting-connector' )   => self::format_time( $settings['last_data_applied_at'] ),
				__( 'آخرین دورهٔ تأییدشده', 'pos-accounting-connector' )    => self::format_time( $settings['last_sync_ok_at'] ),
			),
			self::page_url( 'pos-connector-synchronization' ),
			__( 'همگام‌سازی', 'pos-accounting-connector' ),
			__( 'یک صف خالی «اعمال شد» نیست؛ صفر اعمال ممکن است دورهٔ خالی باشد.', 'pos-accounting-connector' )
		);
		self::status_card(
			'dashicons-warning',
			__( 'صف و توجه', 'pos-accounting-connector' ),
			(int) $open['failed'] > 0 ? __( 'نیازمند بررسی', 'pos-accounting-connector' ) : ( (int) $open['pending'] > 0 ? __( 'در جریان', 'pos-accounting-connector' ) : __( 'پاک', 'pos-accounting-connector' ) ),
			$queue_tone,
			array(
				__( 'ناموفق', 'pos-accounting-connector' ) => (int) $open['failed'],
				__( 'در انتظار', 'pos-accounting-connector' ) => (int) $open['pending'],
				__( 'قدیمی‌ترین ناموفق', 'pos-accounting-connector' ) => $open['oldestFailedAt'] ? self::format_age( $open['oldestFailedAt'] ) : '—',
			),
			self::page_url( 'pos-connector-queue', (int) $open['failed'] > 0 ? array( 'pos_queue_status' => 'failed' ) : array() ),
			__( 'بررسی صف', 'pos-accounting-connector' )
		);
		echo '</div>';
	}

	private static function status_card( $icon, $title, $badge, $tone, array $rows, $href, $link_label, $note = '' ) {
		echo '<article class="pos-status-card pos-status-card--' . esc_attr( $tone ) . '">';
		echo '<div class="pos-status-card__head"><span class="dashicons ' . esc_attr( $icon ) . '" aria-hidden="true"></span><h2>' . esc_html( $title ) . '</h2></div>';
		echo self::status_badge( $badge, $tone ); // phpcs:ignore WordPress.Security.EscapeOutput.OutputNotEscaped
		echo '<dl>';
		foreach ( $rows as $key => $value ) {
			echo '<div><dt>' . esc_html( $key ) . '</dt><dd>' . esc_html( (string) $value ) . '</dd></div>';
		}
		echo '</dl>';
		if ( '' !== $note ) {
			echo '<p class="description">' . esc_html( $note ) . '</p>';
		}
		echo '<a class="pos-status-card__link" href="' . esc_url( $href ) . '">' . esc_html( $link_label ) . '</a>';
		echo '</article>';
	}

	/**
	 * The per-domain state the issue asks for (#1206 UX-01), with the two
	 * domains whose freshness the plugin genuinely cannot measure marked
	 * «نامشخص» instead of borrowing the product number.
	 *
	 * @return array<int,array<string,mixed>>
	 */
	private static function domain_definitions( array $snapshot ) {
		$s          = $snapshot['settings'];
		$order_map   = pos_connector_order_resync_schedules();
		$product_map = pos_connector_resync_schedules();
		$order_rate   = isset( $order_map[ $s['resync_orders_schedule'] ] ) ? $order_map[ $s['resync_orders_schedule'] ] : __( 'نامشخص', 'pos-accounting-connector' );
		$product_rate = isset( $product_map[ $s['resync_products_schedule'] ] ) ? $product_map[ $s['resync_products_schedule'] ] : __( 'نامشخص', 'pos-accounting-connector' );
		return array(
			array(
				'key'     => 'orders',
				'label'   => __( 'سفارش‌ها و برگشت وجه', 'pos-accounting-connector' ),
				'enabled' => ! empty( $s['sync_orders'] ),
				'last'    => $s['last_orders_sweep_at'],
				'next'    => $snapshot['next']['orders'],
				'cadence' => $order_rate,
				'topics'  => array( 'order.', 'orders.', 'refund.' ),
				'kind'    => 'orders',
				'note'    => '',
				'href'    => self::page_url( 'pos-connector-queue', array( 'pos_queue_status' => 'open', 'pos_queue_search' => 'order' ) ),
			),
			array(
				'key'     => 'products',
				'label'   => __( 'محصولات و تنوع‌ها', 'pos-accounting-connector' ),
				'enabled' => ! empty( $s['sync_products'] ),
				'last'    => $s['last_products_sweep_at'],
				'next'    => $snapshot['next']['products'],
				'cadence' => $product_rate,
				'topics'  => array( 'product.', 'catalogue.' ),
				'kind'    => 'products',
				'note'    => '',
				'href'    => self::page_url( 'pos-connector-queue', array( 'pos_queue_status' => 'open', 'pos_queue_search' => 'product' ) ),
			),
			array(
				'key'     => 'stock',
				'label'   => __( 'موجودی', 'pos-accounting-connector' ),
				'enabled' => ! empty( $s['apply_stock'] ),
				'last'    => '',
				'next'    => null,
				'cadence' => __( 'با رویداد محصول', 'pos-accounting-connector' ),
				'topics'  => array(),
				'kind'    => '',
				'note'    => __( 'شواهد جداگانه‌ای برای موجودی در وردپرس ثبت نمی‌شود؛ مقدار اعمال‌شده را در «بیزامیز ← وردپرس» و پنل بیزامیز ببینید.', 'pos-accounting-connector' ),
				'href'    => '',
			),
			array(
				'key'     => 'prices',
				'label'   => __( 'قیمت‌ها', 'pos-accounting-connector' ),
				'enabled' => ! empty( $s['apply_prices'] ),
				'last'    => '',
				'next'    => null,
				'cadence' => __( 'با رویداد محصول', 'pos-accounting-connector' ),
				'topics'  => array(),
				'kind'    => '',
				'note'    => __( 'قیمت و موجودی از یک رویداد محصول می‌آیند؛ شمارش مستقل قیمت در وردپرس وجود ندارد.', 'pos-accounting-connector' ),
				'href'    => '',
			),
			array(
				'key'     => 'customers',
				'label'   => __( 'مشتریان', 'pos-accounting-connector' ),
				'enabled' => ! empty( $s['sync_customers'] ),
				'last'    => $s['last_customers_sweep_at'],
				'next'    => $snapshot['next']['customers'],
				'cadence' => __( 'روزانه (ثابت)', 'pos-accounting-connector' ),
				'topics'  => array( 'customer.', 'customers.' ),
				'kind'    => 'customers',
				'note'    => '',
				'href'    => self::page_url( 'pos-connector-queue', array( 'pos_queue_status' => 'open', 'pos_queue_search' => 'customer' ) ),
			),
			array(
				'key'     => 'content',
				'label'   => __( 'محتوا و طبقه‌بندی‌ها', 'pos-accounting-connector' ),
				'enabled' => true,
				'last'    => $s['last_content_sweep_at'],
				'next'    => $snapshot['next']['content'],
				'cadence' => __( 'روزانه (ثابت)', 'pos-accounting-connector' ),
				'topics'  => array( 'content.', 'media.', 'taxonomy.' ),
				'kind'    => 'content',
				'note'    => '',
				'href'    => self::page_url( 'pos-connector-queue', array( 'pos_queue_status' => 'open', 'pos_queue_search' => 'content' ) ),
			),
		);
	}

	/** Open rows that belong to one domain, summed from one grouped query. */
	private static function domain_open_counts( array $topics, array $by_topic ) {
		$pending = 0;
		$failed  = 0;
		foreach ( $by_topic as $topic => $counts ) {
			foreach ( $topics as $prefix ) {
				if ( 0 === strpos( (string) $topic, $prefix ) ) {
					$pending += isset( $counts['pending'] ) ? (int) $counts['pending'] : 0;
					$failed  += isset( $counts['failed'] ) ? (int) $counts['failed'] : 0;
					break;
				}
			}
		}
		return array( 'pending' => $pending, 'failed' => $failed );
	}

	private static function render_domain_health( array $snapshot ) {
		$domains = self::domain_definitions( $snapshot );
		?>
		<section class="pos-panel">
			<h2><?php esc_html_e( 'دامنه‌های همگام‌سازی', 'pos-accounting-connector' ); ?></h2>
			<p class="description"><?php esc_html_e( '«آخرین بازخوانی» پایان خواندن محلی است؛ «وضعیت کار» از کرون و کاتالوگ در جریان می‌آید. صفر در یک دامنه به معنای کامل بودن دامنهٔ دیگر نیست.', 'pos-accounting-connector' ); ?></p>
			<div class="pos-domain-list">
				<?php foreach ( $domains as $domain ) : ?>
					<?php
					$counts = self::domain_open_counts( $domain['topics'], $snapshot['by_topic'] );
					$job    = '' !== $domain['kind'] ? self::manual_job_state( $domain['kind'], $snapshot ) : null;
					$tone   = $domain['enabled'] ? 'good' : 'warn';
					?>
					<article class="pos-domain">
						<header class="pos-domain__head">
							<h3><?php echo esc_html( $domain['label'] ); ?></h3>
							<?php echo self::status_badge( $domain['enabled'] ? __( 'فعال', 'pos-accounting-connector' ) : __( 'غیرفعال از پنل', 'pos-accounting-connector' ), $tone ); // phpcs:ignore WordPress.Security.EscapeOutput.OutputNotEscaped ?>
						</header>
						<dl>
							<div><dt><?php esc_html_e( 'دوره', 'pos-accounting-connector' ); ?></dt><dd><?php echo esc_html( $domain['cadence'] ); ?></dd></div>
							<div><dt><?php esc_html_e( 'آخرین بازخوانی', 'pos-accounting-connector' ); ?></dt><dd><?php echo esc_html( $domain['last'] ? self::format_time( $domain['last'] ) : '—' ); ?></dd></div>
							<div>
								<dt><?php esc_html_e( 'وضعیت کار', 'pos-accounting-connector' ); ?></dt>
								<dd>
									<?php if ( $job ) : ?>
										<?php echo self::status_badge( $job['label'], $job['tone'] ); // phpcs:ignore WordPress.Security.EscapeOutput.OutputNotEscaped ?>
										<?php $progress = self::job_progress_label( $domain['kind'], $job ); ?>
										<?php if ( '' !== $progress ) : ?><span class="pos-domain__detail"><?php echo esc_html( $progress ); ?></span><?php endif; ?>
									<?php else : ?>
										<?php esc_html_e( 'شواهد مستقل ندارد', 'pos-accounting-connector' ); ?>
									<?php endif; ?>
								</dd>
							</div>
							<div>
								<dt><?php esc_html_e( 'در صف', 'pos-accounting-connector' ); ?></dt>
								<dd>
									<?php if ( $domain['topics'] ) : ?>
										<?php
										echo esc_html(
											sprintf(
												/* translators: 1: pending, 2: failed */
												__( '%1$d در انتظار، %2$d ناموفق', 'pos-accounting-connector' ),
												(int) $counts['pending'],
												(int) $counts['failed']
											)
										);
										?>
									<?php else : ?>
										<?php esc_html_e( '—', 'pos-accounting-connector' ); ?>
									<?php endif; ?>
								</dd>
							</div>
							<div><dt><?php esc_html_e( 'اجرای بعدی', 'pos-accounting-connector' ); ?></dt><dd><?php echo esc_html( $domain['next'] ? self::format_timestamp( (int) $domain['next'] ) : __( '—', 'pos-accounting-connector' ) ); ?></dd></div>
						</dl>
						<?php if ( '' !== $domain['note'] ) : ?><p class="description"><?php echo esc_html( $domain['note'] ); ?></p><?php endif; ?>
						<?php if ( '' !== $domain['href'] ) : ?><a class="pos-domain__link" href="<?php echo esc_url( $domain['href'] ); ?>"><?php esc_html_e( 'رویدادهای این دامنه', 'pos-accounting-connector' ); ?></a><?php endif; ?>
					</article>
				<?php endforeach; ?>
			</div>
		</section>
		<?php
	}

	/** The interruption as history with a resolution time — never a live banner. */
	private static function render_history( array $snapshot ) {
		$settings = $snapshot['settings'];
		if ( empty( $settings['incident_at'] ) ) {
			return;
		}
		?>
		<section class="pos-panel">
			<h2><?php esc_html_e( 'تاریخچهٔ وقفه', 'pos-accounting-connector' ); ?></h2>
			<p>
				<?php
				echo esc_html(
					sprintf(
						/* translators: 1: when the interruption started, 2: whether and when it was fixed */
						__( 'آخرین وقفه: %1$s — %2$s', 'pos-accounting-connector' ),
						self::format_time( $settings['incident_at'] ),
						! empty( $settings['incident_open'] )
							? __( 'هنوز باز است', 'pos-accounting-connector' )
							: sprintf(
								/* translators: %s: resolution time */
								__( 'رفع‌شده در %s', 'pos-accounting-connector' ),
								self::format_time( $settings['incident_recovered_at'] )
							)
					)
				);
				?>
			</p>
			<p class="description"><?php esc_html_e( 'این تاریخچه است، نه هشدار جاری؛ وضعیت فعلی در بالای صفحه است.', 'pos-accounting-connector' ); ?></p>
		</section>
		<?php
	}

	private static function next_cron_label( $hook ) {
		$at = wp_next_scheduled( $hook );
		return $at ? self::format_timestamp( (int) $at ) : __( 'زمان‌بندی نشده', 'pos-accounting-connector' );
	}

	private static function render_connection( $settings ) {
		echo '<section class="pos-panel"><h2>' . esc_html__( 'اتصال', 'pos-accounting-connector' ) . '</h2>';
		echo '<p>' . esc_html__( 'این صفحه فقط تنظیمات محلی حمل‌ونقل را نگه می‌دارد. کلیدهای همگام‌سازی سفارش/محصول/مشتری از پنل بیزامیز می‌آیند.', 'pos-accounting-connector' ) . '</p>';
		self::render_connection_form( $settings );
		echo '</section>';
	}

	private static function action_button( $action, $label, $class = 'secondary', $confirm = '' ) {
		?>
		<form method="post" action="<?php echo esc_url( admin_url( 'admin-post.php' ) ); ?>" class="pos-inline-action" <?php echo $confirm ? 'data-confirm="' . esc_attr( $confirm ) . '"' : ''; ?> data-pos-busy>
			<?php wp_nonce_field( $action ); ?>
			<input type="hidden" name="action" value="<?php echo esc_attr( $action ); ?>" />
			<?php submit_button( $label, $class, 'submit', false ); ?>
		</form>
		<?php
	}

	/**
	 * A job button that refuses a duplicate submission while the same kind is
	 * queued, running or processing (#1206 UX-03). The server still refuses a
	 * second event; this is what makes the screen say so.
	 */
	private static function job_action_button( $kind, $action, $label, $class, $confirm, array $snapshot ) {
		$state = self::manual_job_state( $kind, $snapshot );
		if ( in_array( $state['state'], array( 'queued', 'running', 'processing' ), true ) ) {
			echo '<button type="button" class="button" disabled aria-disabled="true">'
				. esc_html( $label . ' — ' . $state['label'] )
				. '</button>';
			return;
		}
		self::action_button( $action, $label, $class, $confirm );
	}

	/**
	 * «همگام‌سازی» as a domain list with one safe primary action (#1206 UX-03).
	 *
	 * The fast delta sync and the expensive full backfills are deliberately
	 * separate: the first is the everyday button, the second names its load and
	 * asks for confirmation. A queued/running job disables its own button.
	 */
	private static function render_synchronization( $settings, array $snapshot ) {
		self::render_job_summary( $snapshot );
		$open = $snapshot['open'];
		?>
		<section class="pos-panel">
			<h2><?php esc_html_e( 'همگام‌سازی و زمان‌بندی', 'pos-accounting-connector' ); ?></h2>
			<p><?php esc_html_e( '«اجرای سریع حمل‌ونقل» صف را در اولین اجرای کرون می‌فرستد. بازخوانی‌های کامل برای جبران رویدادی است که قلاب آن از دست رفته؛ روی کاتالوگ بزرگ پرهزینه‌اند.', 'pos-accounting-connector' ); ?></p>
			<div class="pos-actions">
				<?php self::job_action_button( 'sync', 'pos_connector_sync_now', __( 'اجرای سریع حمل‌ونقل', 'pos-accounting-connector' ), 'primary', '', $snapshot ); ?>
				<a class="button" href="<?php echo esc_url( self::page_url( 'pos-connector-queue', array( 'pos_queue_status' => 'failed' ) ) ); ?>"><?php esc_html_e( 'مشاهدهٔ ناموفق‌ها', 'pos-accounting-connector' ); ?></a>
			</div>
			<?php if ( (int) $open['failed'] > 0 ) : ?>
				<div class="notice notice-error inline"><p>
					<?php
					echo esc_html(
						sprintf(
							/* translators: 1: failed count, 2: age of the oldest failure */
							__( '%1$d رویداد ناموفق (قدیمی‌ترین %2$s). در «صف و خطاها» می‌توانید فقط ردیف‌های انتخاب‌شده را دوباره بفرستید.', 'pos-accounting-connector' ),
							(int) $open['failed'],
							$open['oldestFailedAt'] ? self::format_age( $open['oldestFailedAt'] ) : __( 'نامشخص', 'pos-accounting-connector' )
						)
					);
					?>
				</p></div>
			<?php endif; ?>
			<h3><?php esc_html_e( 'اقدام‌های دامنه', 'pos-accounting-connector' ); ?></h3>
			<p class="description"><?php esc_html_e( 'بازخوانی کامل کاتالوگ ممکن است چند نوبت کرون طول بکشد و تعداد زیادی رویداد در صف بسازد. فقط وقتی لازم است اجرا شود.', 'pos-accounting-connector' ); ?></p>
			<div class="pos-actions">
				<?php
				self::job_action_button(
					'products',
					'pos_connector_resync_products',
					__( 'بازخوانی کامل کاتالوگ', 'pos-accounting-connector' ),
					'secondary',
					__( 'بازخوانی کامل کاتالوگ ممکن است روی فروشگاه بزرگ زمان‌بر باشد و تعداد زیادی رویداد در صف بسازد. ادامه می‌دهید؟', 'pos-accounting-connector' ),
					$snapshot
				);
				self::job_action_button( 'orders', 'pos_connector_resync_orders', __( 'بازخوانی سفارش‌ها', 'pos-accounting-connector' ), 'secondary', '', $snapshot );
				self::job_action_button( 'customers', 'pos_connector_resync_customers', __( 'بازخوانی مشتریان', 'pos-accounting-connector' ), 'secondary', '', $snapshot );
				self::job_action_button( 'content', 'pos_connector_resync_content', __( 'بازخوانی محتوا و رسانه', 'pos-accounting-connector' ), 'secondary', '', $snapshot );
				?>
			</div>
			<?php self::render_domain_health( $snapshot ); ?>
			<p class="description"><?php esc_html_e( 'این دوره‌ها فقط با زمان‌بند وردپرس یا کرون سیستم اجرا می‌شوند. اگر DISABLE_WP_CRON روشن است، یک خط crontab کافی است؛ خط دوم نسازید تا دو زمان‌بند موازی همان کار را دو بار نگیرند. اجرای بعدی هر دامنه در کارت همان دامنه آمده است.', 'pos-accounting-connector' ); ?> <a href="<?php echo esc_url( self::page_url( 'pos-connector-diagnostics' ) ); ?>"><?php esc_html_e( 'دستور کرون و عیب‌یابی', 'pos-accounting-connector' ); ?></a></p>
			<form method="post" action="<?php echo esc_url( admin_url( 'admin-post.php' ) ); ?>" class="pos-form pos-schedule-form" data-pos-busy>
				<?php wp_nonce_field( 'pos_connector_schedule' ); ?>
				<input type="hidden" name="action" value="pos_connector_schedule" />
				<label><span><?php esc_html_e( 'بازخوانی سفارش‌ها', 'pos-accounting-connector' ); ?></span><select name="resync_orders_schedule"><?php foreach ( pos_connector_order_resync_schedules() as $key => $label ) : ?><option value="<?php echo esc_attr( $key ); ?>" <?php selected( $settings['resync_orders_schedule'], $key ); ?>><?php echo esc_html( $label ); ?></option><?php endforeach; ?></select></label>
				<label><span><?php esc_html_e( 'بازه سفارش‌ها (روز)', 'pos-accounting-connector' ); ?></span><input name="resync_orders_days" type="number" min="1" max="365" value="<?php echo esc_attr( (int) $settings['resync_orders_days'] ); ?>" /></label>
				<label><span><?php esc_html_e( 'بازخوانی کاتالوگ', 'pos-accounting-connector' ); ?></span><select name="resync_products_schedule"><?php foreach ( pos_connector_resync_schedules() as $key => $label ) : ?><option value="<?php echo esc_attr( $key ); ?>" <?php selected( $settings['resync_products_schedule'], $key ); ?>><?php echo esc_html( $label ); ?></option><?php endforeach; ?></select></label>
				<?php submit_button( __( 'ذخیره زمان‌بندی', 'pos-accounting-connector' ), 'primary', 'submit', false ); ?>
			</form>
		</section>
		<?php
	}

	/** Non-blocking, dismissible job result panel. */
	private static function render_job_summary( array $snapshot ) {
		$labels = array(
			'sync'      => __( 'اجرای سریع حمل‌ونقل', 'pos-accounting-connector' ),
			'products'  => __( 'بازخوانی کاتالوگ', 'pos-accounting-connector' ),
			'orders'    => __( 'بازخوانی سفارش‌ها', 'pos-accounting-connector' ),
			'customers' => __( 'بازخوانی مشتریان', 'pos-accounting-connector' ),
			'content'   => __( 'بازخوانی محتوا', 'pos-accounting-connector' ),
		);
		$rows = array();
		foreach ( $labels as $kind => $label ) {
			$state = self::manual_job_state( $kind, $snapshot );
			if ( 'none' === $state['state'] ) {
				continue;
			}
			$progress = self::job_progress_label( $kind, $state );
			$when     = '';
			if ( ! empty( $state['record']['completed_at'] ) ) {
				$when = self::format_age( $state['record']['completed_at'] );
			} elseif ( ! empty( $state['record']['started_at'] ) ) {
				$when = self::format_age( $state['record']['started_at'] );
			} elseif ( ! empty( $state['record']['queued_at'] ) ) {
				$when = self::format_age( $state['record']['queued_at'] );
			}
			$rows[] = array( $label, $state, $progress, $when );
		}
		if ( empty( $rows ) ) {
			return;
		}
		?>
		<section class="pos-panel pos-job-summary" id="pos-job-summary" aria-live="polite">
			<div class="pos-panel__head">
				<h2><?php esc_html_e( 'وضعیت اقدام‌های اخیر', 'pos-accounting-connector' ); ?></h2>
				<button type="button" class="button-link pos-dismiss" data-pos-dismiss="#pos-job-summary" aria-label="<?php esc_attr_e( 'بستن این پیام', 'pos-accounting-connector' ); ?>">×</button>
			</div>
			<ul class="pos-job-list">
				<?php foreach ( $rows as $row ) : ?>
					<li>
						<strong><?php echo esc_html( $row[0] ); ?>:</strong>
						<?php echo self::status_badge( $row[1]['label'], $row[1]['tone'] ); // phpcs:ignore WordPress.Security.EscapeOutput.OutputNotEscaped ?>
						<?php if ( '' !== $row[2] ) : ?><span><?php echo esc_html( $row[2] ); ?></span><?php endif; ?>
						<?php if ( '' !== $row[3] ) : ?><span class="description"><?php echo esc_html( $row[3] ); ?></span><?php endif; ?>
						<?php if ( ! empty( $row[1]['record']['id'] ) ) : ?><span class="description"><?php esc_html_e( 'شناسهٔ کار:', 'pos-accounting-connector' ); ?> <code dir="ltr"><?php echo esc_html( substr( (string) $row[1]['record']['id'], 0, 8 ) ); ?></code></span><?php endif; ?>
					</li>
				<?php endforeach; ?>
			</ul>
		</section>
		<?php
	}

	/**
	 * The local queue, one bounded server-side page at a time (#1206 UX-04).
	 *
	 * Deliberately not a client-side table: a 10,000-row queue must never be
	 * rendered or shipped to the browser. Filters are read-only GET state, and
	 * the page only receives topic/reference/status/attempts/timestamps and a
	 * sanitized error line — never the event payload, a token or customer data.
	 */
	private static function render_queue( array $snapshot ) {
		$counts   = $snapshot['counts'];
		$open     = $snapshot['open'];
		$statuses = array(
			'open'     => __( 'باز (در انتظار و ناموفق)', 'pos-accounting-connector' ),
			'pending'  => __( 'در انتظار', 'pos-accounting-connector' ),
			'deferred' => __( 'تلاش مجدد زمان‌بندی‌شده', 'pos-accounting-connector' ),
			'failed'   => __( 'ناموفق', 'pos-accounting-connector' ),
			'sent'     => __( 'ارسال‌شده', 'pos-accounting-connector' ),
			'all'      => __( 'همه', 'pos-accounting-connector' ),
		);
		$status = isset( $_GET['pos_queue_status'] ) ? sanitize_key( wp_unslash( $_GET['pos_queue_status'] ) ) : 'open';
		if ( ! isset( $statuses[ $status ] ) ) {
			$status = 'open';
		}
		$search = isset( $_GET['pos_queue_search'] ) ? sanitize_text_field( wp_unslash( $_GET['pos_queue_search'] ) ) : '';
		$after  = isset( $_GET['pos_queue_after'] ) ? max( 0, (int) $_GET['pos_queue_after'] ) : 0;
		$page   = POS_Connector_Queue::page( $after, 20, $status, $search );
		$link   = static function ( array $extra ) {
			return add_query_arg(
				array_merge( array( 'page' => 'pos-connector-queue' ), $extra ),
				admin_url( 'admin.php' )
			);
		};
		$tones = array(
			'sent'    => 'good',
			'failed'  => 'bad',
			'pending' => 'neutral',
		);
		$status_labels = array(
			'pending' => __( 'در انتظار', 'pos-accounting-connector' ),
			'failed'  => __( 'ناموفق', 'pos-accounting-connector' ),
			'sent'    => __( 'ارسال‌شده', 'pos-accounting-connector' ),
		);
		$has_failed = false;
		foreach ( $page['rows'] as $row ) {
			if ( 'failed' === $row['status'] ) {
				$has_failed = true;
				break;
			}
		}
		?>
		<section class="pos-panel">
			<h2><?php esc_html_e( 'صف محلی وردپرس ← بیزامیز', 'pos-accounting-connector' ); ?></h2>
			<p><?php esc_html_e( 'این صف داخل وردپرس است و فقط یک جهت دارد: رویدادهای وردپرس که هنوز به بیزامیز نرسیده‌اند. صف خروجی بیزامیز ← وردپرس جداست. فقط موضوع، شناسه، وضعیت و خطای پاک‌سازی‌شده نمایش داده می‌شود؛ محتوای رویداد و اطلاعات مشتری هرگز اینجا دیده نمی‌شود.', 'pos-accounting-connector' ); ?></p>
			<div class="pos-grid pos-grid--cards"><?php self::card( __( 'وضعیت صف', 'pos-accounting-connector' ), array( __( 'در انتظار', 'pos-accounting-connector' ) => (int) $counts['pending'], __( 'در بک‌آف', 'pos-accounting-connector' ) => (int) $open['deferred'], __( 'ناموفق', 'pos-accounting-connector' ) => (int) $counts['failed'], __( 'ارسال‌شده', 'pos-accounting-connector' ) => (int) $counts['sent'] ) ); ?></div>
			<form method="get" action="<?php echo esc_url( admin_url( 'admin.php' ) ); ?>" class="pos-form pos-queue-filters">
				<input type="hidden" name="page" value="pos-connector-queue" />
				<label>
					<span><?php esc_html_e( 'وضعیت', 'pos-accounting-connector' ); ?></span>
					<select name="pos_queue_status">
						<?php foreach ( $statuses as $value => $label ) : ?>
							<option value="<?php echo esc_attr( $value ); ?>" <?php selected( $status, $value ); ?>><?php echo esc_html( $label ); ?></option>
						<?php endforeach; ?>
					</select>
				</label>
				<label>
					<span><?php esc_html_e( 'جست‌وجو', 'pos-accounting-connector' ); ?></span>
					<input type="search" name="pos_queue_search" value="<?php echo esc_attr( $search ); ?>" placeholder="<?php esc_attr_e( 'موضوع یا شناسهٔ رویداد', 'pos-accounting-connector' ); ?>" />
				</label>
				<?php submit_button( __( 'اعمال', 'pos-accounting-connector' ), 'secondary', 'submit', false ); ?>
			</form>
			<p class="description" aria-live="polite">
				<?php
				echo esc_html(
					sprintf(
						/* translators: 1: rows shown, 2: failed count, 3: age of oldest failure */
						__( 'نمایش %1$d رویداد در این صفحه؛ %2$d ناموفق در کل صف (قدیمی‌ترین: %3$s). حداکثر ۲۰ رویداد در هر صفحه.', 'pos-accounting-connector' ),
						count( $page['rows'] ),
						(int) $open['failed'],
						$open['oldestFailedAt'] ? self::format_age( $open['oldestFailedAt'] ) : __( '—', 'pos-accounting-connector' )
					)
				);
				?>
			</p>
			<form method="post" action="<?php echo esc_url( admin_url( 'admin-post.php' ) ); ?>" id="pos-queue-bulk" data-pos-queue-bulk data-pos-busy>
				<?php wp_nonce_field( 'pos_connector_retry_selected' ); ?>
				<input type="hidden" name="action" value="pos_connector_retry_selected" />
				<div class="pos-queue-scroll">
					<table class="widefat striped pos-queue-table">
						<thead>
							<tr>
								<th scope="col" class="pos-queue-select"><input type="checkbox" id="pos-queue-select-all" aria-label="<?php esc_attr_e( 'انتخاب همهٔ ناموفق‌های این صفحه', 'pos-accounting-connector' ); ?>" <?php disabled( ! $has_failed ); ?> /></th>
								<th scope="col"><?php esc_html_e( 'موضوع', 'pos-accounting-connector' ); ?></th>
								<th scope="col"><?php esc_html_e( 'شناسه', 'pos-accounting-connector' ); ?></th>
								<th scope="col"><?php esc_html_e( 'وضعیت', 'pos-accounting-connector' ); ?></th>
								<th scope="col"><?php esc_html_e( 'تلاش', 'pos-accounting-connector' ); ?></th>
								<th scope="col"><?php esc_html_e( 'ایجاد', 'pos-accounting-connector' ); ?></th>
								<th scope="col"><?php esc_html_e( 'تلاش بعدی', 'pos-accounting-connector' ); ?></th>
								<th scope="col"><?php esc_html_e( 'آخرین خطا', 'pos-accounting-connector' ); ?></th>
							</tr>
						</thead>
						<tbody>
							<?php if ( empty( $page['rows'] ) ) : ?>
								<tr><td colspan="8"><?php esc_html_e( 'در این فیلتر رویدادی نیست.', 'pos-accounting-connector' ); ?></td></tr>
							<?php endif; ?>
							<?php foreach ( $page['rows'] as $row ) : ?>
								<?php
								$next_ts     = $row['availableAt'] ? strtotime( $row['availableAt'] ) : false;
								$is_deferred = 'pending' === $row['status'] && $next_ts && $next_ts > time();
								$label       = $is_deferred ? __( 'در بک‌آف', 'pos-accounting-connector' ) : ( isset( $status_labels[ $row['status'] ] ) ? $status_labels[ $row['status'] ] : $row['status'] );
								$row_tone    = $is_deferred ? 'warn' : ( isset( $tones[ $row['status'] ] ) ? $tones[ $row['status'] ] : 'neutral' );
								?>
								<tr>
									<td class="pos-queue-select">
										<?php if ( 'failed' === $row['status'] ) : ?>
											<input type="checkbox" name="pos_queue_ids[]" value="<?php echo esc_attr( (int) $row['id'] ); ?>" class="pos-queue-select" aria-label="<?php echo esc_attr( sprintf( /* translators: 1: topic, 2: remote id */ __( 'انتخاب رویداد %1$s با شناسهٔ %2$s', 'pos-accounting-connector' ), $row['topic'], $row['remoteId'] ) ); ?>" />
										<?php endif; ?>
									</td>
									<td><code dir="ltr"><?php echo esc_html( $row['topic'] ); ?></code></td>
									<td><code dir="ltr"><?php echo esc_html( '' !== $row['remoteId'] ? $row['remoteId'] : '—' ); ?></code></td>
									<td><?php echo self::status_badge( $label, $row_tone ); // phpcs:ignore WordPress.Security.EscapeOutput.OutputNotEscaped ?></td>
									<td><?php echo esc_html( (int) $row['attempts'] ); ?></td>
									<td><?php echo esc_html( self::format_time( $row['createdAt'] ) ); ?></td>
									<td><?php echo esc_html( $is_deferred ? self::format_time( $row['availableAt'] ) : '—' ); ?></td>
									<td><?php echo esc_html( $row['lastError'] ? $row['lastError'] : '—' ); ?></td>
								</tr>
							<?php endforeach; ?>
						</tbody>
					</table>
				</div>
				<div class="pos-actions">
					<button type="submit" class="button button-primary" id="pos-queue-retry-selected" data-pos-queue-retry><?php esc_html_e( 'تلاش دوباره برای انتخاب‌شده‌ها', 'pos-accounting-connector' ); ?></button>
					<span class="description"><?php esc_html_e( 'حداکثر ۵۰ رویداد ناموفق در هر بار؛ فقط ردیف‌های ناموفق قابل انتخاب‌اند.', 'pos-accounting-connector' ); ?></span>
				</div>
			</form>
			<div class="pos-actions">
				<?php if ( $page['next'] ) : ?>
					<a class="button" href="<?php echo esc_url( $link( array( 'pos_queue_status' => $status, 'pos_queue_search' => $search, 'pos_queue_after' => (int) $page['next'] ) ) ); ?>"><?php esc_html_e( 'صفحهٔ بعد', 'pos-accounting-connector' ); ?></a>
				<?php endif; ?>
				<?php if ( $after > 0 ) : ?>
					<a class="button" href="<?php echo esc_url( $link( array( 'pos_queue_status' => $status, 'pos_queue_search' => $search ) ) ); ?>"><?php esc_html_e( 'بازگشت به ابتدای فهرست', 'pos-accounting-connector' ); ?></a>
				<?php endif; ?>
				<?php self::action_button( 'pos_connector_retry', __( 'تلاش دوباره برای همهٔ ناموفق‌ها', 'pos-accounting-connector' ), 'secondary', __( 'همهٔ رویدادهای ناموفق دوباره در صف قرار می‌گیرند. ادامه می‌دهید؟', 'pos-accounting-connector' ) ); ?>
			</div>
		</section>
		<?php
	}

	/**
	 * Diagnostics as three separate tests and one bounded, filterable log
	 * (#1206 UX-05/07). The three tests are deliberately not merged: a ping
	 * proves the token, a probe proves the scheduler, and a verified cycle
	 * proves data moved. The old screen answered all three with one green
	 * timestamp.
	 */
	private static function render_diagnostics( $settings, array $snapshot ) {
		$filters = POS_Connector_Log::request_filters( $_GET );
		$before  = isset( $_GET['pos_log_before'] ) ? max( 0, (int) $_GET['pos_log_before'] ) : 0;
		$page    = POS_Connector_Log::page( $before, POS_Connector_Log::PAGE_LIMIT, $filters );
		$link    = static function ( array $extra ) {
			return add_query_arg(
				array_merge( array( 'page' => 'pos-connector-diagnostics' ), $extra ),
				admin_url( 'admin.php' )
			);
		};
		$domains = POS_Connector_Log::filter_domains();
		$domain_labels = array(
			'all'        => __( 'همه', 'pos-accounting-connector' ),
			'sync'       => __( 'همگام‌سازی', 'pos-accounting-connector' ),
			'queue'      => __( 'صف و خروجی', 'pos-accounting-connector' ),
			'connection' => __( 'اتصال و تنظیمات', 'pos-accounting-connector' ),
			'cron'       => __( 'کرون و آزمایش', 'pos-accounting-connector' ),
			'updates'    => __( 'به‌روزرسانی', 'pos-accounting-connector' ),
		);
		$cron_state = $snapshot['cron'];
		?>
		<section class="pos-panel">
			<h2><?php esc_html_e( 'عیب‌یابی', 'pos-accounting-connector' ); ?></h2>
			<?php if ( ! pos_connector_woocommerce_active() ) : ?><div class="notice notice-error inline"><p><?php esc_html_e( 'ووکامرس فعال نیست؛ همگام‌سازی فروشگاهی متوقف است اما اتصال و به‌روزرسانی افزونه قابل بررسی است.', 'pos-accounting-connector' ); ?></p></div><?php endif; ?>
			<p><?php esc_html_e( 'سه آزمون جدا: اتصال، اجرای واقعی زمان‌بند، و رسیدن داده. موفقیت یکی، موفقیت دیگری را ثابت نمی‌کند.', 'pos-accounting-connector' ); ?></p>
			<div class="pos-test-grid">
				<article class="pos-test">
					<h3><?php esc_html_e( '۱) اتصال', 'pos-accounting-connector' ); ?></h3>
					<p><?php esc_html_e( 'آدرس، توکن، امضا و ساعت. این آزمایش «کرون» نیست.', 'pos-accounting-connector' ); ?></p>
					<p><?php esc_html_e( 'آخرین آزمایش موفق:', 'pos-accounting-connector' ); ?> <?php echo esc_html( self::format_time( $settings['last_ping_ok_at'] ) ); ?></p>
					<form method="post" action="<?php echo esc_url( admin_url( 'admin-post.php' ) ); ?>" class="pos-inline-action" data-pos-busy>
						<?php wp_nonce_field( 'pos_connector_test' ); ?>
						<input type="hidden" name="action" value="pos_connector_test" />
						<?php submit_button( __( 'آزمایش اتصال (فقط اتصال)', 'pos-accounting-connector' ), 'secondary', 'submit', false ); ?>
					</form>
				</article>
				<article class="pos-test">
					<h3><?php esc_html_e( '۲) زمان‌بند واقعی', 'pos-accounting-connector' ); ?></h3>
					<p><?php esc_html_e( 'یک رویداد جداگانه زمان‌بندی می‌شود؛ فقط اجرای واقعی زمان‌بند آن را «اثبات» می‌کند.', 'pos-accounting-connector' ); ?></p>
					<?php self::render_cron_probe( $settings ); ?>
					<div class="pos-actions"><?php self::action_button( 'pos_connector_cron_probe', __( 'تست کرون و مسیر همگام‌سازی', 'pos-accounting-connector' ), 'secondary' ); ?></div>
				</article>
				<article class="pos-test">
					<h3><?php esc_html_e( '۳) همگام‌سازی سرتاسری', 'pos-accounting-connector' ); ?></h3>
					<p><?php esc_html_e( 'آخرین دوره‌ای که همهٔ فازهایش موفق یا تأییدشده-خالی بود.', 'pos-accounting-connector' ); ?></p>
					<p><?php echo esc_html( self::format_time( $settings['last_sync_ok_at'] ) ); ?></p>
					<p><?php esc_html_e( 'آخرین دادهٔ اعمال‌شده:', 'pos-accounting-connector' ); ?> <?php echo esc_html( self::format_time( $settings['last_data_applied_at'] ) ); ?></p>
					<p><?php esc_html_e( 'صف:', 'pos-accounting-connector' ); ?> <?php echo esc_html( sprintf( /* translators: 1: pending, 2: failed */ __( '%1$d در انتظار، %2$d ناموفق', 'pos-accounting-connector' ), (int) $snapshot['open']['pending'], (int) $snapshot['open']['failed'] ) ); ?></p>
					<p class="description"><?php esc_html_e( 'اگر هیچ داده‌ای اعمال نشده باشد، پاسخ «نامشخص» است؛ یک صف خالی به‌تنهایی «موفق» نیست.', 'pos-accounting-connector' ); ?></p>
					<a class="button" href="<?php echo esc_url( self::page_url( 'pos-connector-synchronization' ) ); ?>"><?php esc_html_e( 'اجرای سریع', 'pos-accounting-connector' ); ?></a>
					<a class="button" href="<?php echo esc_url( self::page_url( 'pos-connector-queue' ) ); ?>"><?php esc_html_e( 'صف و خطاها', 'pos-accounting-connector' ); ?></a>
				</article>
			</div>
			<details open>
				<summary><?php esc_html_e( 'کرون واقعی — وضعیت فعلی و اثبات آن', 'pos-accounting-connector' ); ?></summary>
				<?php
				self::card(
					__( 'آنچه واقعاً اندازه‌گیری شده', 'pos-accounting-connector' ),
					array(
						__( 'حالت', 'pos-accounting-connector' ) => self::cron_state_label(),
						__( 'دلیل', 'pos-accounting-connector' ) => self::cron_reason_label( $cron_state['reason'] ),
						__( 'آخرین شروع اجرا', 'pos-accounting-connector' ) => self::format_time( $settings['last_run_at'] ),
						__( 'آخرین پایان دوره', 'pos-accounting-connector' ) => self::format_time( $settings['last_run_completed_at'] ),
						__( 'آخرین دورهٔ تأییدشده', 'pos-accounting-connector' ) => self::format_time( $settings['last_sync_ok_at'] ),
						__( 'آخرین آزمایش اتصال (اثبات کرون نیست)', 'pos-accounting-connector' ) => self::format_time( $settings['last_ping_ok_at'] ),
						__( 'اجرای سریع بعدی', 'pos-accounting-connector' ) => self::next_cron_label( POS_CONNECTOR_CRON_HOOK ),
					)
				);
				?>
				<?php if ( ! empty( $settings['last_cycle_phases'] ) && is_array( $settings['last_cycle_phases'] ) ) : ?>
					<h3><?php esc_html_e( 'فازهای آخرین دوره', 'pos-accounting-connector' ); ?></h3>
					<table class="widefat striped"><thead><tr><th scope="col"><?php esc_html_e( 'فاز', 'pos-accounting-connector' ); ?></th><th scope="col"><?php esc_html_e( 'وضعیت', 'pos-accounting-connector' ); ?></th><th scope="col"><?php esc_html_e( 'شمارش', 'pos-accounting-connector' ); ?></th><th scope="col"><?php esc_html_e( 'خطا', 'pos-accounting-connector' ); ?></th></tr></thead><tbody>
					<?php foreach ( $settings['last_cycle_phases'] as $phase ) : ?>
						<?php if ( ! is_array( $phase ) ) { continue; } ?>
						<tr>
							<td><code dir="ltr"><?php echo esc_html( isset( $phase['phase'] ) ? $phase['phase'] : '' ); ?></code></td>
							<td><?php echo esc_html( isset( $phase['status'] ) ? $phase['status'] : '' ); ?></td>
							<td><code dir="ltr"><?php echo esc_html( isset( $phase['counts'] ) ? wp_json_encode( $phase['counts'] ) : '{}' ); ?></code></td>
							<td><?php echo esc_html( isset( $phase['error'] ) ? $phase['error'] : '—' ); ?></td>
						</tr>
					<?php endforeach; ?>
					</tbody></table>
				<?php endif; ?>
				<details>
					<summary><?php esc_html_e( 'دستور کرون و جزئیات فنی', 'pos-accounting-connector' ); ?></summary>
					<?php if ( pos_connector_uses_system_cron() ) : ?>
						<p><?php esc_html_e( 'DISABLE_WP_CRON در wp-config.php روشن است: یعنی زمان‌بندِ وابسته به بازدید وردپرس خاموش است. این به‌تنهایی خرابی نیست — اجرای کارها به کرون سیستم شما بستگی دارد، و تنها اثباتش «آخرین شروع اجرا» در بالاست، نه «آزمایش اتصال».', 'pos-accounting-connector' ); ?></p>
					<?php else : ?>
						<p><?php esc_html_e( 'DISABLE_WP_CRON تعریف نشده است: کرون داخلی وردپرس فقط هنگام بازدید از سایت اجرا می‌شود و در فروشگاه کم‌تردد عقب می‌افتد. برای بازهٔ دقیق، همین یک خط را در crontab بگذارید.', 'pos-accounting-connector' ); ?></p>
					<?php endif; ?>
					<p><?php esc_html_e( 'یک خط کافی است (خط دوم نسازید؛ دو زمان‌بند موازی همان کارها را دو بار می‌گیرند):', 'pos-accounting-connector' ); ?></p>
					<p><code dir="ltr"><?php echo esc_html( implode( "\n", pos_connector_system_cron_examples() ) ); ?></code></p>
					<p><?php esc_html_e( 'اگر و فقط اگر لاگ کرون خطای open_basedir را نشان داد، همین یک خط را با این نسخه اجرا کنید (برای کاربر root گزینهٔ --allow-root را اضافه کنید). محدودیت امنیتی سرور را به‌صورت کلی خاموش نکنید:', 'pos-accounting-connector' ); ?></p>
					<p><code dir="ltr"><?php echo esc_html( pos_connector_system_cron_open_basedir_example() ); ?></code></p>
					<p><?php esc_html_e( 'برای عیب‌یابی کامل و بدون تغییر داده:', 'pos-accounting-connector' ); ?> <code dir="ltr">wp pos-connector doctor</code> — <?php esc_html_e( 'و برای مانیتورینگ:', 'pos-accounting-connector' ); ?> <code dir="ltr">wp pos-connector doctor --json</code> <?php esc_html_e( '(هنگام خرابی فعلی با کد خروج غیرصفر).', 'pos-accounting-connector' ); ?></p>
				</details>
			</details>
			<details>
				<summary><?php esc_html_e( 'گزارش رویدادها و خروجی پشتیبانی', 'pos-accounting-connector' ); ?></summary>
				<form method="get" action="<?php echo esc_url( admin_url( 'admin.php' ) ); ?>" class="pos-form pos-log-filters">
					<input type="hidden" name="page" value="pos-connector-diagnostics" />
					<label>
						<span><?php esc_html_e( 'شدت', 'pos-accounting-connector' ); ?></span>
						<select name="pos_log_level">
							<?php foreach ( array( 'all' => __( 'همه', 'pos-accounting-connector' ), 'info' => __( 'اطلاع', 'pos-accounting-connector' ), 'error' => __( 'خطا', 'pos-accounting-connector' ) ) as $value => $label ) : ?>
								<option value="<?php echo esc_attr( $value ); ?>" <?php selected( $filters['level'], $value ); ?>><?php echo esc_html( $label ); ?></option>
							<?php endforeach; ?>
						</select>
					</label>
					<label>
						<span><?php esc_html_e( 'دامنه', 'pos-accounting-connector' ); ?></span>
						<select name="pos_log_domain">
							<?php foreach ( array_keys( $domains ) as $value ) : ?>
								<option value="<?php echo esc_attr( $value ); ?>" <?php selected( $filters['domain'], $value ); ?>><?php echo esc_html( isset( $domain_labels[ $value ] ) ? $domain_labels[ $value ] : $value ); ?></option>
							<?php endforeach; ?>
						</select>
					</label>
					<label>
						<span><?php esc_html_e( 'بازه', 'pos-accounting-connector' ); ?></span>
						<select name="pos_log_range">
							<?php foreach ( array( '1h' => __( 'یک ساعت', 'pos-accounting-connector' ), '24h' => __( '۲۴ ساعت', 'pos-accounting-connector' ), '7d' => __( '۷ روز', 'pos-accounting-connector' ), '30d' => __( '۳۰ روز', 'pos-accounting-connector' ), 'all' => __( 'همه', 'pos-accounting-connector' ) ) as $value => $label ) : ?>
								<option value="<?php echo esc_attr( $value ); ?>" <?php selected( $filters['range'], $value ); ?>><?php echo esc_html( $label ); ?></option>
							<?php endforeach; ?>
						</select>
					</label>
					<?php submit_button( __( 'اعمال', 'pos-accounting-connector' ), 'secondary', 'submit', false ); ?>
				</form>
				<p class="description" aria-live="polite"><?php echo esc_html( sprintf( /* translators: %d: rows shown */ __( 'نمایش %d رویداد در این صفحه؛ حداکثر ۲۰ مورد.', 'pos-accounting-connector' ), count( $page['rows'] ) ) ); ?></p>
				<div class="pos-log-scroll">
					<table class="widefat striped">
						<thead><tr><th scope="col"><?php esc_html_e( 'زمان', 'pos-accounting-connector' ); ?></th><th scope="col"><?php esc_html_e( 'شدت', 'pos-accounting-connector' ); ?></th><th scope="col"><?php esc_html_e( 'رویداد', 'pos-accounting-connector' ); ?></th><th scope="col"><?php esc_html_e( 'پیام', 'pos-accounting-connector' ); ?></th></tr></thead>
						<tbody>
						<?php if ( empty( $page['rows'] ) ) : ?><tr><td colspan="4"><?php esc_html_e( 'در این فیلتر رویدادی نیست.', 'pos-accounting-connector' ); ?></td></tr><?php endif; ?>
						<?php foreach ( $page['rows'] as $entry ) : ?>
							<tr>
								<td title="<?php echo esc_attr( $entry['created_at'] . ' UTC' ); ?>"><?php echo esc_html( self::format_time( $entry['created_at'] ) ); ?></td>
								<td><?php echo self::status_badge( 'error' === $entry['level'] ? __( 'خطا', 'pos-accounting-connector' ) : __( 'اطلاع', 'pos-accounting-connector' ), 'error' === $entry['level'] ? 'bad' : 'neutral' ); // phpcs:ignore WordPress.Security.EscapeOutput.OutputNotEscaped ?></td>
								<td><code dir="ltr"><?php echo esc_html( $entry['action'] ); ?></code></td>
								<td><?php echo esc_html( $entry['message'] ); ?></td>
							</tr>
						<?php endforeach; ?>
						</tbody>
					</table>
				</div>
				<div class="pos-actions">
					<?php if ( $page['next'] ) : ?>
						<a class="button" href="<?php echo esc_url( $link( array( 'pos_log_level' => $filters['level'], 'pos_log_domain' => $filters['domain'], 'pos_log_range' => $filters['range'], 'pos_log_before' => (int) $page['next'] ) ) ); ?>"><?php esc_html_e( 'رویدادهای قدیمی‌تر', 'pos-accounting-connector' ); ?></a>
					<?php endif; ?>
					<?php if ( $before > 0 ) : ?>
						<a class="button" href="<?php echo esc_url( $link( array( 'pos_log_level' => $filters['level'], 'pos_log_domain' => $filters['domain'], 'pos_log_range' => $filters['range'] ) ) ); ?>"><?php esc_html_e( 'بازگشت به جدیدترین', 'pos-accounting-connector' ); ?></a>
					<?php endif; ?>
				</div>
				<form method="post" action="<?php echo esc_url( admin_url( 'admin-post.php' ) ); ?>" class="pos-inline-action" data-pos-busy>
					<?php wp_nonce_field( 'pos_connector_export_diagnostics' ); ?>
					<input type="hidden" name="action" value="pos_connector_export_diagnostics" />
					<input type="hidden" name="pos_log_level" value="<?php echo esc_attr( $filters['level'] ); ?>" />
					<input type="hidden" name="pos_log_domain" value="<?php echo esc_attr( $filters['domain'] ); ?>" />
					<input type="hidden" name="pos_log_range" value="<?php echo esc_attr( $filters['range'] ); ?>" />
					<?php submit_button( __( 'دریافت گزارش پشتیبانی (JSON)', 'pos-accounting-connector' ), 'secondary', 'submit', false ); ?>
				</form>
				<p class="description"><?php esc_html_e( 'گزارش شامل نسخه‌ها، وضعیت کرون، فازهای آخرین دوره، خلاصهٔ صف و رویدادهای پاک‌سازی‌شدهٔ همین فیلترهاست؛ بدون توکن، محتوای رویداد یا اطلاعات مشتری.', 'pos-accounting-connector' ); ?></p>
			</details>
			<?php self::render_recent_invocations( 20 ); ?>
		</section>
		<?php
	}

	/**
	 * The last few scheduler invocations (#1206 P1: current vs historical).
	 *
	 * Five lines on the dashboard, all twenty on Diagnostics. Relative times,
	 * not calendar dates: «۳ دقیقه پیش» is the same sentence in every locale
	 * and needs no conversion, and time-of-day is not a date.
	 */
	private static function render_recent_invocations( $limit = 5 ) {
		$entries = POS_Connector_Invocation_Log::recent( max( 1, (int) $limit ) );
		if ( empty( $entries ) ) {
			return;
		}
		echo '<section class="pos-panel"><h2>' . esc_html__( 'اجراهای اخیر زمان‌بند', 'pos-accounting-connector' ) . '</h2><ul>';
		foreach ( $entries as $entry ) {
			$started = isset( $entry['startedAtUnix'] ) ? (int) $entry['startedAtUnix'] : 0;
			$when    = $started > 0
				? sprintf(
					/* translators: %s: human-readable time difference, e.g. «۳ دقیقه» */
					__( '%s پیش', 'pos-accounting-connector' ),
					human_time_diff( $started, time() )
				)
				: __( 'نامشخص', 'pos-accounting-connector' );
			$clock = $started > 0 ? get_date_from_gmt( gmdate( 'Y-m-d H:i:s', $started ), 'H:i:s' ) : '—';
			$code  = isset( $entry['exitCode'] ) ? (int) $entry['exitCode'] : null;
			$parts = array(
				$clock,
				$when,
				isset( $entry['driver'] ) ? $entry['driver'] : '?',
				null === $code ? __( 'کد نامشخص', 'pos-accounting-connector' ) : sprintf( __( 'کد %d', 'pos-accounting-connector' ), $code ),
			);
			if ( isset( $entry['runtimeMs'] ) && null !== $entry['runtimeMs'] ) {
				$parts[] = sprintf( '%.1f' . __( 'ثانیه', 'pos-accounting-connector' ), ( (int) $entry['runtimeMs'] ) / 1000 );
			}
			if ( isset( $entry['outcome'] ) && 'interrupted' === $entry['outcome'] ) {
				// The one outcome a later run cannot clean up for you.
				$parts[] = __( 'نیمه‌کاره ماند (فرآیند از بین رفت)', 'pos-accounting-connector' );
			} elseif ( ! empty( $entry['verdict'] ) ) {
				$parts[] = (string) $entry['verdict'];
			}
			echo '<li>' . esc_html( implode( ' — ', $parts ) ) . '</li>';
		}
		echo '</ul></section>';
	}

	/**
	 * The probe's stage-by-stage outcome (#1206 P0).
	 *
	 * Deliberately a list of stages rather than a badge: «صف شد» and «اجرا شد»
	 * are the difference between a scheduled event and a working scheduler, and
	 * that difference is the whole reason this control exists.
	 */
	private static function render_cron_probe( $settings ) {
		$probe = isset( $settings['cron_probe'] ) && is_array( $settings['cron_probe'] ) ? $settings['cron_probe'] : array();
		$state = POS_Connector_Health::probe_state( $probe, time() );
		if ( 'none' === $state['state'] ) {
			echo '<p>' . esc_html__( 'هنوز آزمایشی انجام نشده است.', 'pos-accounting-connector' ) . '</p>';
			return;
		}
		$stages = array(
			array( __( '۱) زمان‌بندی رویداد', 'pos-accounting-connector' ), (string) ( isset( $probe['queued_at'] ) ? $probe['queued_at'] : '' ), ! empty( $probe['queued_at'] ) ),
			array( __( '۲) اجرا توسط زمان‌بند', 'pos-accounting-connector' ), (string) ( isset( $probe['executed_at'] ) ? $probe['executed_at'] : '' ), ! empty( $probe['executed_at'] ) ),
			array( __( '۳) رسیدن گزارش امضاشده', 'pos-accounting-connector' ), (string) ( isset( $probe['reported_at'] ) ? $probe['reported_at'] : '' ), ! empty( $probe['reported_at'] ) ),
		);
		echo '<table class="widefat striped pos-probe"><tbody>';
		foreach ( $stages as $stage ) {
			echo '<tr><td>' . esc_html( $stage[0] ) . '</td><td>'
				. self::status_badge( $stage[2] ? __( 'انجام شد', 'pos-accounting-connector' ) : __( 'انجام نشده', 'pos-accounting-connector' ), $stage[2] ? 'good' : 'warn' ) // phpcs:ignore WordPress.Security.EscapeOutput.OutputNotEscaped
				. '</td><td dir="ltr">' . esc_html( $stage[1] ? $stage[1] . ' UTC' : '—' ) . '</td></tr>';
		}
		echo '</tbody></table>';
		echo '<p>' . esc_html(
			sprintf(
				/* translators: 1: state, 2: reason, 3: seconds until the probe expires */
				__( 'وضعیت: %1$s (%2$s) — %3$d ثانیه تا انقضا.', 'pos-accounting-connector' ),
				$state['state'],
				$state['reason'],
				$state['expiresIn']
			)
		) . '</p>';
		if ( 'expired' === $state['state'] ) {
			echo '<div class="notice notice-error inline"><p>' . esc_html__( 'رویداد زمان‌بندی شد اما هیچ اجرایی آن را برنداشت: زمان‌بند وردپرس (WP-Cron یا کرون سیستم) در حال اجرای رویدادهای سررسید نیست. کرون سرور را بررسی کنید — «آزمایش اتصال» موفق بودن این را ثابت نمی‌کند.', 'pos-accounting-connector' ) . '</p></div>';
		}
	}

	private static function card( $title, $rows ) {
		echo '<section class="pos-card"><h2>' . esc_html( $title ) . '</h2><dl>';
		foreach ( $rows as $key => $value ) {
			echo '<div><dt>' . esc_html( $key ) . '</dt><dd>' . esc_html( (string) $value ) . '</dd></div>';
		}
		echo '</dl></section>';
	}

	/**
	 * «کرون اجرا می‌شود» / «کند» / «اجرا نمی‌شود» — from when the fast lane
	 * last started, never from a button press (#1149, refined by #1206).
	 *
	 * The three answers exist because one boolean could not tell a shared host
	 * that started 100s late from a scheduler that has not fired for hours.
	 */
	private static function cron_state_label() {
		$state = POS_Connector_Health::cron_state( pos_connector_settings(), time() );
		switch ( $state['state'] ) {
			case 'paused':
				return __( 'متوقف از سمت پنل', 'pos-accounting-connector' );
			case 'test_only':
				return __( 'کرون هرگز اجرا نشده — فقط آزمایش اتصال انجام شده', 'pos-accounting-connector' );
			case 'failed':
				/* translators: %s: how long ago the sync last started */
				return sprintf( __( 'اجرا نمی‌شود — آخرین اجرا %s پیش', 'pos-accounting-connector' ), human_time_diff( $state['reference_ts'], time() ) );
			case 'delayed':
				/* translators: %s: how long ago the sync last started */
				return sprintf( __( 'دیرکرده — آخرین اجرا %s پیش', 'pos-accounting-connector' ), human_time_diff( $state['reference_ts'], time() ) );
			case 'healthy':
				return __( 'در حال اجرا', 'pos-accounting-connector' );
			default:
				return __( 'اتصال فعال نیست', 'pos-accounting-connector' );
		}
	}

	/** The stable reason code as a sentence. */
	private static function cron_reason_label( $reason ) {
		$map = array(
			'not_configured'  => __( 'اتصال کامل نشده', 'pos-accounting-connector' ),
			'paused_by_app'   => __( 'از پنل بیزامیز متوقف شده', 'pos-accounting-connector' ),
			'no_start_since'  => __( 'از آخرین شروع، چند بازه گذشته', 'pos-accounting-connector' ),
			'never_ran'       => __( 'هنوز اجرا نشده', 'pos-accounting-connector' ),
			'missed_starts'   => __( 'چند اجرای متوالی از دست رفته', 'pos-accounting-connector' ),
			'recent_start'    => __( 'شروع تازه', 'pos-accounting-connector' ),
			'awaiting_first_run' => __( 'منتظر اولین اجرا', 'pos-accounting-connector' ),
			'ping_without_cron' => __( 'فقط آزمایش اتصال انجام شده', 'pos-accounting-connector' ),
		);
		return isset( $map[ (string) $reason ] ) ? $map[ (string) $reason ] : (string) $reason;
	}

	private static function render_updates() {
		$update = POS_Connector_Updater::cached();
		?>
		<section class="pos-panel">
			<h2><?php esc_html_e( 'به‌روزرسانی افزونه', 'pos-accounting-connector' ); ?></h2>
			<?php if ( ! empty( $update['error'] ) && empty( $update['ok'] ) ) : ?>
				<div class="notice notice-info inline"><p><?php echo esc_html( POS_Connector_Updater::explain_error( $update['error'] ) ); ?> <code dir="ltr"><?php echo esc_html( $update['error'] ); ?></code></p></div>
			<?php endif; ?>
			<?php if ( ! empty( $update['ok'] ) && ! empty( $update['fallback_from'] ) ) : ?>
				<div class="notice notice-warning inline"><p><?php esc_html_e( 'سرور اصلی به‌روزرسانی در دسترس نبود؛ نتیجه از GitHub گرفته شد.', 'pos-accounting-connector' ); ?> <code dir="ltr"><?php echo esc_html( $update['fallback_from'] ); ?></code></p></div>
			<?php endif; ?>
			<?php self::card( __( 'نسخه و منبع', 'pos-accounting-connector' ), array( __( 'نسخه نصب‌شده', 'pos-accounting-connector' ) => POS_CONNECTOR_VERSION, __( 'آخرین نسخه', 'pos-accounting-connector' ) => $update['version'] ? $update['version'] : __( 'نامشخص', 'pos-accounting-connector' ), __( 'آخرین بررسی', 'pos-accounting-connector' ) => $update['checked_at'] ? self::format_timestamp( (int) $update['checked_at'] ) : '—', __( 'منبع', 'pos-accounting-connector' ) => POS_Connector_Updater::update_url() ? POS_Connector_Updater::update_url() : __( 'GitHub اختیاری/توسعه', 'pos-accounting-connector' ) ) ); ?>
			<form method="post" action="<?php echo esc_url( admin_url( 'admin-post.php' ) ); ?>" class="pos-inline-action" data-pos-busy>
				<?php wp_nonce_field( 'pos_connector_check_update' ); ?><input type="hidden" name="action" value="pos_connector_check_update" /><?php submit_button( __( 'بررسی به‌روزرسانی', 'pos-accounting-connector' ), 'secondary', 'submit', false ); ?>
			</form>
		</section>
		<?php
	}
}
