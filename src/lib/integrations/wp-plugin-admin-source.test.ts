import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const main = readFileSync("wordpress-plugin/pos-accounting-connector/pos-accounting-connector.php", "utf8");
const admin = readFileSync("wordpress-plugin/pos-accounting-connector/includes/class-pos-admin.php", "utf8");
const settings = readFileSync("wordpress-plugin/pos-accounting-connector/includes/class-pos-settings.php", "utf8");
const sync = readFileSync("wordpress-plugin/pos-accounting-connector/includes/class-pos-sync.php", "utf8");
const queue = readFileSync("wordpress-plugin/pos-accounting-connector/includes/class-pos-queue.php", "utf8");
const log = readFileSync("wordpress-plugin/pos-accounting-connector/includes/class-pos-log.php", "utf8");
const updater = readFileSync("wordpress-plugin/pos-accounting-connector/includes/class-pos-updater.php", "utf8");
const workflow = readFileSync(".github/workflows/build-plugin-zip.yml", "utf8");

describe("WordPress plugin admin architecture", () => {
  it("registers a top-level Eshobe menu instead of a WooCommerce submenu", () => {
    expect(admin).toContain("add_menu_page");
    expect(admin).toContain("dashicons-store");
    expect(settings).not.toContain("add_action( 'admin_menu'");
  });

  it("keeps admin and updater available when WooCommerce is missing", () => {
    expect(main.indexOf("POS_Connector_Admin::init()")).toBeLessThan(main.indexOf("if ( ! pos_connector_woocommerce_active() )"));
    expect(main).toContain("داشبورد و عیب‌یابی افزونه در دسترس است");
  });

  it("has separate sections for dashboard, connection, sync, queue, diagnostics and updates", () => {
    for (const slug of ["pos-connector-connection", "pos-connector-synchronization", "pos-connector-queue", "pos-connector-diagnostics", "pos-connector-updates"]) {
      expect(admin).toContain(slug);
    }
  });

  it("validates manual actions before claiming success", () => {
    // One guard decides for every data-moving button (#1149 B5): the per-domain
    // switch (`{domain}_disabled`), the app's pause, WooCommerce and the link.
    expect(settings).toContain("$domain . '_disabled'");
    expect(settings).toContain("nothing_to_retry");
    expect(settings).toContain("woo_missing");
    expect(settings).toContain("'paused'");
    expect(settings).toContain("last_run_stats");
  });
});

describe("WordPress plugin protocol", () => {
  it("sends telemetry and capabilities during handshake", () => {
    expect(sync).toContain("'capabilities'");
    expect(sync).toContain("'telemetry'");
    expect(sync).toContain("localQueuePending");
  });

  // Issue #942 (F12): the heartbeat carries the per-event problem list so
  // the app can show which plugin events are stuck and why — metadata only,
  // never payloads.
  it("reports stuck local-queue events per event in telemetry", () => {
    expect(queue).toContain("function recent_problems");
    expect(queue).toContain("status IN ('pending', 'failed')");
    expect(sync).toContain("'localQueueRecent'");
    expect(sync).toContain("POS_Connector_Queue::recent_problems( 10 )");
  });

  it("emits explicit full-sync completion markers and identifies tagged customer rows", () => {
    for (const topic of ["catalogue.sync_completed", "orders.sync_completed", "customers.sync_completed", "content.sync_completed"]) {
      expect(sync).toContain(topic);
    }
    expect(sync).toContain("__pos_customer_sync_id");
    expect(sync).toContain("'sync_id'  => $sync_id");
    expect(sync).toContain("'expected_count'  => 0,");
    expect(sync).toContain("++$state['expected_count'];");
    expect(sync).toContain("'count'    => $expected_count,");
    expect(sync).toContain("$sync_id . ':' . $customer->get_id()");
    expect(sync).toContain("POS_Connector_Queue::enqueue( 'customer.updated', $queue_id, $payload )");
    expect(sync).toContain("customer_export_user_ids_after");
    expect(sync).toContain("'_order_count'");
    expect(sync).toContain("customer_export_row_enqueue_failed");
    expect(sync).toContain("self::on_customer_changed( $user_id, false );");
    expect(sync).toContain("schedule_pending_customer_exports();");
    expect(sync).toContain("wp_schedule_single_event");
    expect(sync).toContain("continue_customer_export");
  });

  it("reports remote customer deletions without deleting local accounting history", () => {
    expect(sync).toContain("add_action( 'delete_user', array( __CLASS__, 'on_customer_deleted' )");
    expect(sync).toContain("'customer.deleted'");
    expect(sync).toContain("'deleted_at' => gmdate( 'c' )");
    expect(sync).toContain("'customer.deleted',");
  });

  it("exports full product taxonomy snapshots", () => {
    expect(sync).toContain("catalogue.taxonomy_terms");
    expect(sync).toContain("get_object_taxonomies( 'product'");
    expect(sync).toContain("wp_get_post_terms( $post_id, $taxonomy )");
  });

  it("requires operation ids before applying non-idempotent jobs", () => {
    expect(sync).toContain("operation_id_missing_for_non_idempotent_refund");
    expect(sync).toContain("operation_id_missing_for_non_idempotent_post_create");
    expect(sync).toContain("operation_id_missing_for_non_idempotent_media_create");
  });

  // Issue #942 (F01/F10): protocol 3 echoes the lease generation on every
  // ack so a stale worker cannot close a newer attempt, and a policy-off
  // stock/price job is acked `skipped`, never `done`.
  it("echoes the lease token on acks and distinguishes skipped from done", () => {
    expect(sync).toContain("'protocolVersion' => 3");
    expect(sync).toContain("$job['leaseToken']");
    expect(sync).toContain("$ack['leaseToken']");
    expect(sync).toContain("'skipped:apply_stock_disabled'");
    expect(sync).toContain("'skipped:apply_prices_disabled'");
    expect(sync).toContain("$ack['status'] = 'skipped'");
  });

  it("echoes the push operation id back on the attachment it created, not on any other attachment event", () => {
    // apply_media_create() stamps the meta right after the sideload...
    expect(sync).toContain("update_post_meta( $attachment_id, '_pos_operation_id', $operation_id )");
    // ...and content_payload() reads it back, only inside the attachment
    // branch, only when the meta is actually set.
    const attachmentBranch = sync.slice(sync.indexOf("public static function content_payload"), sync.indexOf("return $payload;", sync.indexOf("public static function content_payload")));
    expect(attachmentBranch).toContain("get_post_meta( $post->ID, '_pos_operation_id', true )");
    expect(attachmentBranch).toContain("$payload['operation_id']");
  });

  it("echoes the operation id on posts and pages too, so a queued create can be verified (issue #1075)", () => {
    // apply_post_upsert() stamps the meta on the created post...
    expect(sync).toContain("update_post_meta( (int) $result, '_pos_operation_id', $operation_id )");
    // ...and the non-attachment branch of the payload builder reads it back.
    const builder = sync.slice(sync.indexOf("private static function build_content_payload"), sync.indexOf("return $payload;", sync.indexOf("private static function build_content_payload")));
    const postBranch = builder.slice(builder.indexOf("} else {"));
    expect(postBranch).toContain("get_post_meta( $post->ID, '_pos_operation_id', true )");
    expect(postBranch).toContain("$payload['operation_id']");
  });
});

// Issue #1206: «کرون زمان‌بندی شده است» and «آخرین دوره موفق بود» used to be
// inferable from nothing. These pin the two behaviours that made a broken
// connector look healthy: a success timestamp written after a failed phase,
// and a recovered gap advertised as the current cron state.
describe("truthful cron health (issue #1206)", () => {
  const health = readFileSync("wordpress-plugin/pos-accounting-connector/includes/class-pos-health.php", "utf8");
  const cli = readFileSync("wordpress-plugin/pos-accounting-connector/includes/class-pos-cli.php", "utf8");

  it("records a success timestamp only for a verified cycle", () => {
    const body = sync.slice(sync.indexOf("private static function run_locked"), sync.indexOf("private static function cycle_error_message"));
    expect(body).toContain("$verdict   = POS_Connector_Health::cycle_verdict( $phases );");
    // Three facts, three fields, written in three different places.
    expect(body).toContain("'last_run_completed_at' => $completed,");
    expect(body).toContain("if ( $verdict['verified'] ) {");
    expect(body).toContain("$changes['last_sync_ok_at'] = $completed;");
    expect(body).toContain("$changes['last_data_applied_at'] = $completed;");
    expect(body).not.toMatch(/last_sync_ok_at' => current_time/);
  });

  it("no longer advertises the previous run's staleness as the current state", () => {
    expect(sync).not.toContain("self::$previous_run");
    // The report is graded now, and the gap it ended rides along as history.
    const telemetry = sync.slice(sync.indexOf("private static function telemetry"), sync.indexOf("public static function handshake"));
    expect(telemetry).toContain("POS_Connector_Health::cron_state( $settings, time() )");
    expect(telemetry).toContain("'currentCronState'");
    expect(telemetry).toContain("'previousOutageAt'");
    expect(telemetry).toContain("'recoveredAt'");
    expect(telemetry).toContain("'fastHandlerLastCompletedAt'");
    expect(telemetry).toContain("'lastActualDataAppliedAt'");
  });

  it("never collapses an empty phase and a failed one into the same 0", () => {
    for (const fn of ["push_queue", "pull_jobs"]) {
      const start = sync.indexOf(`function ${fn}( POS_Connector_Client $client )`);
      expect(start, fn).toBeGreaterThan(-1);
      const body = sync.slice(start, start + 3_000);
      expect(body, fn).toContain("POS_Connector_Health::PHASE_EMPTY");
      expect(body, fn).toContain("POS_Connector_Health::PHASE_FAILED");
      expect(body, fn).not.toMatch(/^\t\treturn 0;$/m);
    }
    // Applied but unacknowledged is partial, never done.
    expect(sync).toContain("$ack_error = 'ack_' . $ack['error'];");
    expect(sync).toContain("POS_Connector_Health::PHASE_PARTIAL;");
  });

  it("grades the scheduler with a grace window, and knows a test-only store", () => {
    expect(health).toContain("const DELAYED_AFTER_INTERVALS = 3;");
    expect(health).toContain("const CRITICAL_AFTER_SECONDS = 600;");
    expect(health).toContain("public static function cron_state(");
    expect(health).toContain("public static function cycle_verdict(");
    expect(health).toContain("public static function note_attempt(");
    expect(health).toContain("public static function note_cycle(");
    expect(health).toContain("public static function peek(");
    expect(health).toContain("'test_only'");
    // #1149's two-interval regression is preserved, not redefined.
    expect(health).toContain("const STALE_AFTER_INTERVALS = 2;");
  });

  it("ships a read-only doctor whose exit code is the current failure", () => {
    expect(cli).toContain("public function doctor(");
    expect(cli).toContain("[--json]");
    expect(cli).toContain("[--ping]");
    expect(cli).toContain("WP_CLI::halt( 1 )");
    // A ping is labelled a connection test, never proof of the schedule.
    expect(cli).toContain("connection_test_only");
  });
});

describe("measured latency & Jalali-facing admin (issue #1206 P1 / UX-02)", () => {
  const health = readFileSync("wordpress-plugin/pos-accounting-connector/includes/class-pos-health.php", "utf8");
  const cli = readFileSync("wordpress-plugin/pos-accounting-connector/includes/class-pos-cli.php", "utf8");

  it("measures the local queue's delivery latency from sent rows, and only from sent rows", () => {
    expect(queue).toContain("function delivery_latency(");
    expect(queue).toContain("WHERE status = 'sent'");
    expect(queue).toContain("UNIX_TIMESTAMP(updated_at) - UNIX_TIMESTAMP(created_at)");
    expect(health).toContain("public static function percentiles(");
    // Reported to the app, so the p95 target is graded on evidence there…
    expect(sync).toContain("POS_Connector_Queue::delivery_latency()");
    expect(sync).toContain("'deliveryLatency'");
    // …and printed by the doctor, for a human with a terminal.
    expect(cli).toContain("POS_Connector_Queue::delivery_latency( 500, true )");
    expect(cli).toContain("'cycleRuntimeMs'");
  });

  it("admin timestamps are Jalali-facing, never raw UTC Gregorian strings", () => {
    expect(health).toContain("public static function gregorian_to_jalali(");
    expect(health).toContain("public static function jalali_date_label(");
    expect(admin).toContain("POS_Connector_Health::jalali_date_label(");
    expect(admin).not.toContain("gmdate( 'Y-m-d H:i:s', $at ) . ' UTC'");
    expect(admin).not.toContain("'زمان UTC'");
    expect(admin).not.toContain("echo esc_html( $entry['created_at'] )");
  });
});

describe("WordPress plugin updater", () => {
  it("uses the platform manifest with a package checksum", () => {
    expect(main).toContain("https://updates.eshobe.app/wordpress/pos-accounting-connector/update.json");
    expect(updater).toContain("verify_package_download");
    expect(updater).toContain("checksum");
    expect(workflow).toContain("Add checksum to self-hosted update manifest");
    expect(workflow).toContain("Get-FileHash -Algorithm SHA256");
  });

  it("walks wrapper folders and nested zips before WordPress validates the package", () => {
    expect(updater).toContain("find_plugin_root");
    expect(updater).toContain("maybe_unpack_inner_zip");
    expect(updater).toMatch(/find_plugin_root\([\s\S]*wordpress-plugin\/pos-accounting-connector/);
  });

  it("hands the next filter a trailing-slashed source, so core's check_package glob finds the plugin", () => {
    // Plugin_Upgrader::check_package globs `$source . '*.php'`; find_plugin_root()
    // strips the slash, and a slash-less path made every upload and update fail
    // with "no valid plugin was found" while this plugin was active.
    const body = updater.slice(updater.indexOf("public static function fix_source_dir"), updater.indexOf("private static function find_plugin_root"));
    expect(body).toContain("untrailingslashit( $source ) === $resolved");
    expect(body).toContain("return trailingslashit( $resolved );");
    expect(body).toContain("return trailingslashit( $target );");
    expect(body).not.toMatch(/return \$resolved;|return \$target;/);
  });
});

describe("plugin export sweeps page by keyset cursor, not OFFSET", () => {
  // One export's source, so a pin describes that sweep — the orders sweep
  // legitimately keeps an offset walk as its fallback, which a whole-file
  // assertion could not tell apart from the primary path regressing.
  const bodyOf = (name: string, next: string) => {
    const start = sync.indexOf(`function ${name}`);
    const end = sync.indexOf(`function ${next}`, start);
    expect(start, name).toBeGreaterThan(-1);
    expect(end, next).toBeGreaterThan(start);
    return sync.slice(start, end);
  };

  it("no sweep pages by numbered page any more", () => {
    expect(sync).not.toContain("'paged'");
    expect(sync).not.toContain("'page'   =>");
  });

  it("products, customers and content resume from the last ID seen", () => {
    const products = bodyOf("export_products", "export_orders");
    const customers = bodyOf("export_customers", "export_content");
    const content = bodyOf("export_content", "run_resync_customers");

    for (const [label, body] of [["products", products], ["content", content]] as const) {
      expect(body, label).toContain("$export_id_cursor");
      expect(body, label).toContain("'orderby'");
      expect(body, label).toContain("'ID'");
      expect(body, label).not.toContain("'offset'");
    }
    // Customers sweep by user id through a bounded, keyset-paginated query
    // instead of a `pre_user_query` cursor (#1094/#1040 replaced that walk), so
    // the assertion follows the mechanism that is actually there: the batch is
    // read after the last id seen and the query is never an OFFSET walk.
    expect(customers).toContain("customer_export_user_ids_after");
    expect(customers).toContain("$state['cursor']");
    expect(customers).not.toContain("'offset'");
    expect(products).toContain("add_filter( 'posts_where'");
    expect(content).toContain("add_filter( 'posts_where'");
  });

  it("the cursor filter is always detached again after its one query", () => {
    const adds = sync.split("add_filter( 'posts_where'").length - 1;
    const removes = sync.split("remove_filter( 'posts_where'").length - 1;
    expect(adds).toBeGreaterThan(0);
    expect(removes).toBe(adds);
    const userAdds = sync.split("add_action( 'pre_user_query'").length - 1;
    const userRemoves = sync.split("remove_action( 'pre_user_query'").length - 1;
    expect(userRemoves).toBe(userAdds);
  });

  it("orders keyset on (date_modified, id) with the offset walk kept only as fallback", () => {
    const orders = bodyOf("export_orders", "export_customers");
    expect(orders).toContain("'orderby'       => 'date_modified'");
    expect(orders).toContain("$boundary_seen");
    expect(orders).toContain("$cursor_failed");
    // The fallback exists exactly once, behind the cursor-health check.
    expect(orders.split("'offset'")).toHaveLength(2);
    expect(orders.indexOf("$cursor_failed")).toBeLessThan(orders.indexOf("'offset'"));
  });

  it("the product sweep streams instead of collecting the whole catalogue first", () => {
    const products = bodyOf("export_products", "export_orders");
    expect(products).not.toContain("$parents[]");
    expect(products).not.toContain("$variations[]");
    // Variation-like rows an extension's product type put in the parents pass
    // are carried in the saved export state (a bounded list), not a catalogue.
    const step = bodyOf("product_export_step", "export_orders");
    expect(step).toContain("$state['deferred']");
  });
});

// Issue #1206 UX-04: the «صف و خطاها» screen used to be a count card and a
// retry-all button. A 10,000-row queue has to stay paginated and searchable,
// and the one-time detail a handler leaves for a notice has to reach the page.
describe("WordPress local queue screen (issue #1206 UX-04)", () => {
  it("asks the queue for one bounded, filtered server-side page", () => {
    expect(admin).toContain("POS_Connector_Queue::page( $after, 20, $status, $search )");
    expect(admin).toContain("'pos_queue_status'");
    expect(admin).toContain("'pos_queue_search'");
    expect(admin).toContain("'pos_queue_after'");
    expect(queue).toContain("public static function normalize_page_filters(");
    expect(queue).toContain("$wpdb->esc_like( $search )");
    expect(queue).toContain("implode( ' AND ', $where )");
    // No row bodies, tokens or customer payloads in the list query.
    const page = queue.slice(queue.indexOf("public static function page("), queue.indexOf("private static function format_problem_row"));
    expect(page).toContain("SELECT id, topic, remote_id, status, attempts, last_error, created_at, available_at");
    expect(page).not.toContain("SELECT *");
    expect(page).toContain("LIMIT %d");
  });

  it("prints the detail a handler stored instead of dropping it", () => {
    expect(admin).toMatch(/\$detail\s*=\s*\$notice \? self::take_notice_detail\(\)/);
    expect(admin).toContain("take_notice_detail()");
  });

  it("marks the active section for keyboard and screen-reader users", () => {
    expect(admin).toContain('aria-current="page"');
  });

  it("keeps queue counts lazy on screens that never show them", () => {
    // The snapshot is the one place counts are read, and only for the four
    // screens that draw them; the compact header on Connection/Updates/Torob
    // still gets the scheduler signal without a queue scan (#1610's rule).
    expect(admin).toContain("$full     = ! empty( $settings['base_url'] )");
    expect(admin).toContain("in_array( $section, array( 'dashboard', 'synchronization', 'queue', 'diagnostics' ), true )");
    expect(admin).toContain("if ( $full ) {");
    expect(admin).toContain("self::render_dashboard( $settings, $snapshot )");
    expect(admin).not.toContain("self::render_queue( $counts )");
  });

  it("offers a bounded retry of selected failed rows", () => {
    expect(admin).toContain("pos_queue_ids[]");
    expect(admin).toContain("pos_connector_retry_selected");
    expect(queue).toContain("function normalize_retry_ids(");
    expect(queue).toContain("RETRY_SELECTED_LIMIT = 50");
    expect(queue).toContain("WHERE status = 'failed' AND id IN");
    expect(settings).toContain("pos_connector_retry_selected");
  });
});

// Issue #1206 UX-01/03: the landing page is a console, not a wall of cards,
// and a manual job's progress comes from records plus the live cursors the
// sweeps already keep.
describe("compact truthful status (issue #1206 UX-01)", () => {
  it("renders one compact header, five status cards, one action panel and per-domain state", () => {
    expect(admin).toContain("pos-hero--compact");
    expect(admin).toContain("pos-status-grid");
    expect(admin).toContain("pos-action-required");
    expect(admin).toContain("function overall_health(");
    expect(admin).toContain("function render_domain_health(");
  });

  it("labels missing telemetry instead of guessing", () => {
    expect(admin).toContain("نامشخص");
    expect(admin).toContain("شواهد مستقل ندارد");
    expect(admin).toContain("یک صف خالی «اعمال شد» نیست");
  });
});

describe("manual job progress (issue #1206 UX-03)", () => {
  it("derives queued, running, processing and completed from records and live cursors", () => {
    expect(sync).toContain("MANUAL_JOB_KINDS");
    expect(sync).toContain("function note_manual_job(");
    expect(sync).toContain("function manual_job_processing(");
    expect(sync).toContain("function finish_active_manual_job(");
    expect(admin).toContain("function job_action_button(");
    expect(admin).toContain("disabled aria-disabled=\"true\"");
  });

  it("lets only the observing continuation close a chunked job", () => {
    expect(sync).toContain("finish_active_manual_job(");
    expect(sync).toContain("'products',");
    expect(sync).toContain("'content',");
  });
});

// Issue #1206 UX-05/07: the diagnostics log is a bounded, filtered read and
// the support attachment is sanitized server-side.
describe("filtered, sanitized diagnostics (issue #1206 UX-05/07)", () => {
  it("pages and filters the event log on the server", () => {
    expect(log).toContain("function normalize_filters(");
    expect(log).toContain("function page(");
    expect(log).toContain("ORDER BY id DESC");
    expect(log).toContain("AND id < %d");
    expect(admin).toContain("pos_log_level");
    expect(admin).toContain("POS_Connector_Log::page( $before, POS_Connector_Log::PAGE_LIMIT");
  });

  it("exports a bounded, sanitized support report without the token", () => {
    expect(settings).toContain("function build_diagnostics_report(");
    expect(settings).toContain("function scrub_report(");
    expect(settings).toContain("pos_connector_export_diagnostics");
    expect(log).toContain("EXPORT_LIMIT = 500");
    const body = settings.slice(settings.indexOf("function build_diagnostics_report("), settings.indexOf("function scrub_report("));
    expect(body).not.toContain("'token'");
  });

  it("announces state and labels tables for assistive technology", () => {
    expect(admin).toContain("aria-live");
    expect(admin).toContain('scope="col"');
    expect(admin).toContain('aria-current="page"');
  });
});
