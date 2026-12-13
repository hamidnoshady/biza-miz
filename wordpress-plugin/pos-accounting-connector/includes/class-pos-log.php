<?php
/**
 * The sync log.
 *
 * Separate from the queue on purpose: the queue is *work*, this is *history*.
 * When a shop owner says "the stock is wrong", the question is what this
 * plugin did and when — including the runs where it did nothing, which a
 * work queue by definition does not record.
 */

defined( 'ABSPATH' ) || exit;

class POS_Connector_Log {

	const TABLE = 'pos_connector_log';

	/** Bumped when the log schema changes; with the queue's, it gates `dbDelta()`. */
	const DB_VERSION = 1;

	/** Kept small: this is a diagnostic tail, not an archive. */
	const KEEP_ROWS = 500;

	public static function table_name() {
		global $wpdb;
		return $wpdb->prefix . self::TABLE;
	}

	/** Per-request memo, like the queue's: one `SHOW TABLES` per request is enough. */
	private static $table_present = null;

	public static function table_exists() {
		if ( null !== self::$table_present ) {
			return self::$table_present;
		}
		global $wpdb;
		$table = self::table_name();
		// phpcs:ignore WordPress.DB.DirectDatabaseQuery.DirectQuery, WordPress.DB.DirectDatabaseQuery.NoCaching
		self::$table_present = ( $wpdb->get_var( $wpdb->prepare( 'SHOW TABLES LIKE %s', $wpdb->esc_like( $table ) ) ) === $table );
		return self::$table_present;
	}

	public static function install_table() {
		global $wpdb;
		self::$table_present = null;
		$table   = self::table_name();
		$charset = $wpdb->get_charset_collate();

		require_once ABSPATH . 'wp-admin/includes/upgrade.php';
		dbDelta(
			"CREATE TABLE {$table} (
				id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
				level VARCHAR(16) NOT NULL DEFAULT 'info',
				action VARCHAR(64) NOT NULL,
				message TEXT NULL,
				created_at DATETIME NOT NULL,
				PRIMARY KEY  (id),
				KEY created_at (created_at)
			) {$charset};"
		);
	}

	/**
	 * Mask whatever authorises a request inside a URL that appears in text: the
	 * userinfo and the values of signature/token-like query parameters. A
	 * download URL the app hands this plugin is a credential until it expires,
	 * and an error message ("cURL error 28 … for https://…") echoes it back.
	 * Mirrors src/lib/integrations/url-redact.ts.
	 */
	public static function scrub_urls( $text ) {
		$text = (string) $text;
		if ( false === stripos( $text, 'http' ) ) {
			return $text;
		}
		return preg_replace_callback(
			'~https?://[^\s"\'<>\\^`{|}]+~i',
			static function ( $m ) {
				$url  = $m[0];
				$tail = '';
				if ( preg_match( '~[.,;:!?)\]]+$~', $url, $t ) ) {
					$tail = $t[0];
					$url  = substr( $url, 0, -strlen( $tail ) );
				}
				$url      = preg_replace( '~^(https?://)[^/?#@]*@~i', '$1•••@', $url );
				$fragment = '';
				$hash     = strpos( $url, '#' );
				if ( false !== $hash ) {
					$fragment = substr( $url, $hash );
					$url      = substr( $url, 0, $hash );
				}
				$q = strpos( $url, '?' );
				if ( false !== $q ) {
					$pairs = array();
					foreach ( explode( '&', substr( $url, $q + 1 ) ) as $pair ) {
						$eq   = strpos( $pair, '=' );
						$name = false === $eq ? '' : rawurldecode( substr( $pair, 0, $eq ) );
						if ( false !== $eq && preg_match( '~^(x-amz-.*|x-goog-.*|signature|sig|se|sp|sv|token|access[-_]?token|id[-_]?token|refresh[-_]?token|api[-_]?key|key|secret|credential|password|passwd|auth|authorization|policy|expires)$~i', $name ) ) {
							$pair = substr( $pair, 0, $eq ) . '=•••';
						}
						$pairs[] = $pair;
					}
					$url = substr( $url, 0, $q ) . '?' . implode( '&', $pairs );
				}
				return $url . $fragment . $tail;
			},
			$text
		);
	}

	public static function write( $level, $action, $message = '' ) {
		global $wpdb;
		$wpdb->insert(
			self::table_name(),
			array(
				'level'      => (string) $level,
				'action'     => (string) $action,
				'message'    => self::scrub_urls( is_scalar( $message ) ? (string) $message : wp_json_encode( $message ) ),
				'created_at' => current_time( 'mysql', true ),
			),
			array( '%s', '%s', '%s', '%s' )
		);
	}

	public static function info( $action, $message = '' ) {
		self::write( 'info', $action, $message );
	}

	public static function error( $action, $message = '' ) {
		self::write( 'error', $action, $message );
	}

	public static function recent( $limit = 50 ) {
		global $wpdb;
		$table = self::table_name();
		return $wpdb->get_results(
			$wpdb->prepare( "SELECT * FROM {$table} ORDER BY id DESC LIMIT %d", $limit ),
			ARRAY_A
		);
	}

	/** One bounded page of the diagnostics log (#1206 UX-05/UX-07). */
	const PAGE_LIMIT = 20;

	/** Most rows a sanitized support export may carry. */
	const EXPORT_LIMIT = 500;

	/**
	 * The action families the diagnostics screen may filter by.
	 *
	 * The log stores one `action` word per line; the screen groups them so a
	 * store manager can pick «صف» or «کرون» without knowing the internal
	 * vocabulary. An unknown value falls back to `all`, never to an SQL clause.
	 *
	 * @return array<string,string[]>
	 */
	public static function filter_domains() {
		return array(
			'all'        => array(),
			'sync'       => array( 'run', 'push', 'pull', 'handshake', 'ack', 'paused' ),
			'queue'      => array( 'queue', 'retry', 'export' ),
			'connection' => array( 'test', 'settings' ),
			'cron'       => array( 'probe', 'schedule' ),
			'updates'    => array( 'update' ),
		);
	}

	/**
	 * Normalize the log filters. Pure and allow-listed so the screen cannot
	 * request an unknown level, an unbounded range or an injected action.
	 *
	 * @param string $level  all | info | error.
	 * @param string $domain Key of `filter_domains()`.
	 * @param string $range  1h | 24h | 7d | 30d | all.
	 * @return array{level:string,domain:string,range:string,since:string}
	 */
	public static function normalize_filters( $level, $domain, $range ) {
		$levels  = array( 'all', 'info', 'error' );
		$domains = array_keys( self::filter_domains() );
		$ranges  = array( '1h', '24h', '7d', '30d', 'all' );
		$level   = in_array( (string) $level, $levels, true ) ? (string) $level : 'all';
		$domain  = in_array( (string) $domain, $domains, true ) ? (string) $domain : 'all';
		$range   = in_array( (string) $range, $ranges, true ) ? (string) $range : 'all';
		$seconds = array(
			'1h'  => 3600,
			'24h' => 86400,
			'7d'  => 604800,
			'30d' => 2592000,
		);
		return array(
			'level'  => $level,
			'domain' => $domain,
			'range'  => $range,
			'since'  => isset( $seconds[ $range ] ) ? gmdate( 'Y-m-d H:i:s', time() - $seconds[ $range ] ) : '',
		);
	}

	/**
	 * Read the three filter values from a request array, sanitized.
	 *
	 * @param array $source `$_GET` or `$_POST`.
	 * @return array `normalize_filters()`.
	 */
	public static function request_filters( array $source ) {
		$read = static function ( $key ) use ( $source ) {
			return isset( $source[ $key ] ) && is_string( $source[ $key ] )
				? sanitize_key( wp_unslash( $source[ $key ] ) )
				: 'all';
		};
		return self::normalize_filters( $read( 'pos_log_level' ), $read( 'pos_log_domain' ), $read( 'pos_log_range' ) );
	}

	/**
	 * Build the WHERE clause shared by the page and the export.
	 *
	 * @param array $filters `normalize_filters()`.
	 * @return array{0:string,1:array}
	 */
	private static function where_sql( array $filters ) {
		$where  = array();
		$params = array();
		if ( 'all' !== $filters['level'] ) {
			$where[]  = 'level = %s';
			$params[] = $filters['level'];
		}
		if ( 'all' !== $filters['domain'] ) {
			$domains = self::filter_domains();
			$actions = isset( $domains[ $filters['domain'] ] ) ? $domains[ $filters['domain'] ] : array();
			if ( $actions ) {
				$where[] = 'action IN (' . implode( ',', array_fill( 0, count( $actions ), '%s' ) ) . ')';
				$params  = array_merge( $params, $actions );
			}
		}
		if ( '' !== $filters['since'] ) {
			$where[]  = 'created_at >= %s';
			$params[] = $filters['since'];
		}
		return array( $where ? implode( ' AND ', $where ) : '1=1', $params );
	}

	/**
	 * One keyset page of the diagnostics log, newest first (#1206 UX-05/07).
	 *
	 * `$before` is an exclusive upper bound on the row id — the `next` of the
	 * previous page. A 500-row tail is small, but the screen still renders one
	 * bounded page instead of the whole table, and the shape is ready for a
	 * larger log without a rewrite.
	 *
	 * @param int   $before  Exclusive upper id, or 0 for the newest page.
	 * @param int   $limit   Bounded page size.
	 * @param array $filters `normalize_filters()`.
	 * @return array{rows:array<int,array<string,mixed>>,next:int|null}
	 */
	public static function page( $before = 0, $limit = self::PAGE_LIMIT, array $filters = array() ) {
		$empty = array( 'rows' => array(), 'next' => null );
		if ( ! self::table_exists() ) {
			return $empty;
		}
		global $wpdb;
		$table   = self::table_name();
		$before  = max( 0, (int) $before );
		$limit   = max( 1, min( 50, (int) $limit ) );
		$filters = self::normalize_filters(
			isset( $filters['level'] ) ? $filters['level'] : 'all',
			isset( $filters['domain'] ) ? $filters['domain'] : 'all',
			isset( $filters['range'] ) ? $filters['range'] : 'all'
		);
		list( $where, $params ) = self::where_sql( $filters );
		if ( $before > 0 ) {
			$where   .= ' AND id < %d';
			$params[] = $before;
		}
		$params[] = $limit + 1;
		$rows     = $wpdb->get_results(
			$wpdb->prepare(
				"SELECT id, level, action, message, created_at
				   FROM {$table}
				  WHERE {$where}
				  ORDER BY id DESC
				  LIMIT %d",
				$params
			),
			ARRAY_A
		);
		$rows     = (array) $rows;
		$has_more = count( $rows ) > $limit;
		if ( $has_more ) {
			$rows = array_slice( $rows, 0, $limit );
		}
		$out  = array();
		$next = null;
		foreach ( $rows as $row ) {
			$row['message'] = self::scrub_urls( (string) $row['message'] );
			$out[]          = $row;
			$next           = (int) $row['id'];
		}
		return array( 'rows' => $out, 'next' => $has_more ? $next : null );
	}

	/**
	 * Bounded, sanitized rows for the support export (#1206 UX-05).
	 *
	 * URL-scrubbing runs again on read: a row written before the writer learned
	 * to scrub must not leave the site through an export.
	 *
	 * @param array $filters `normalize_filters()`.
	 * @param int   $limit   Bounded row count.
	 * @return array<int,array<string,string>>
	 */
	public static function export_rows( array $filters = array(), $limit = self::EXPORT_LIMIT ) {
		if ( ! self::table_exists() ) {
			return array();
		}
		global $wpdb;
		$table   = self::table_name();
		$limit   = max( 1, min( self::EXPORT_LIMIT, (int) $limit ) );
		$filters = self::normalize_filters(
			isset( $filters['level'] ) ? $filters['level'] : 'all',
			isset( $filters['domain'] ) ? $filters['domain'] : 'all',
			isset( $filters['range'] ) ? $filters['range'] : 'all'
		);
		list( $where, $params ) = self::where_sql( $filters );
		$params[] = $limit;
		$rows     = $wpdb->get_results(
			$wpdb->prepare(
				"SELECT created_at, level, action, message
				   FROM {$table}
				  WHERE {$where}
				  ORDER BY id DESC
				  LIMIT %d",
				$params
			),
			ARRAY_A
		);
		$out = array();
		foreach ( (array) $rows as $row ) {
			$out[] = array(
				'createdAt' => (string) $row['created_at'],
				'level'     => (string) $row['level'],
				'action'    => (string) $row['action'],
				'message'   => self::scrub_urls( (string) $row['message'] ),
			);
		}
		return $out;
	}

	/** Trim to the newest KEEP_ROWS. Called from the cron run, so it costs nothing on a page view. */
	public static function prune() {
		global $wpdb;
		$table  = self::table_name();
		$cutoff = $wpdb->get_var(
			$wpdb->prepare( "SELECT id FROM {$table} ORDER BY id DESC LIMIT 1 OFFSET %d", self::KEEP_ROWS )
		);
		if ( $cutoff ) {
			$wpdb->query( $wpdb->prepare( "DELETE FROM {$table} WHERE id <= %d", (int) $cutoff ) );
		}
	}
}
