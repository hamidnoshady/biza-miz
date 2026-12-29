#!/usr/bin/env bash
set -Eeuo pipefail

# This script has no user-configurable host, image, target, or database.
mode=${1:-}
if [[ $# != 1 || ! $mode =~ ^(pull|test|cleanup)$ ||
      ${GITHUB_ACTIONS:-} != true || ${RUNNER_ENVIRONMENT:-} != github-hosted ||
      ${GITHUB_REPOSITORY:-} != hamidnoshady/biza-miz ||
      ${GITHUB_REF:-} != refs/tags/compat-1731-1745-reviewed ||
      ${GITHUB_REF_PROTECTED:-} != true || ! ${GITHUB_SHA:-} =~ ^[a-f0-9]{40}$ ||
      ! ${GITHUB_RUN_ID:-} =~ ^[0-9]+$ || ! ${GITHUB_RUN_ATTEMPT:-} =~ ^[0-9]+$ ||
      ! -d ${RUNNER_TEMP:-} ]]; then
  echo 'Refusing to run outside the fixed protected GitHub-hosted CI entry point.' >&2
  exit 2
fi

readonly image=ghcr.io/hamidnoshady/biza-miz
readonly old="$image@sha256:b4dde47a9f430d88b8184c3339a9dc9ad688c14c3055c7c6c66fb244f579d38c"
readonly new="$image@sha256:9038f98e2d041b8f4a646260fbe88c823b544a88683d50d01c976189b6dfa35e"
readonly pg='docker.io/library/postgres@sha256:13549a9e842d6c688c77087e518976f54fa998fb961eeb642e9f86ff0af27caa' # postgres:16-bookworm
readonly migration=0346_ai_standing_action_grants.sql
readonly checksum=d89f35530f078df538cd87ee6b69ffdf3ff44f35d3d9152afe34dd4eb8f7c63d
readonly name="compat-1731-1745-${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT}"
readonly network="$name-net" volume="$name-data" db="$name-db"
readonly label="io.bizamiz.compat.run=$name" evidence="$RUNNER_TEMP/compat-1731-1745.txt"
readonly db_name=compat_only manager_email=compat-manager@example.invalid
readonly biz_id=79295044-3ab5-4530-8302-df8b0fb40c3e loc_id=abf38e48-43d6-4b9f-bed8-c370f4dc29b4
readonly case_id=03aa4ce7-b154-4308-87e0-297c1d097c28 subject='Disposable CRM compatibility case'

note() { printf '%s\n' "$*" | tee -a "$evidence"; }
fail() { note "FAIL: $*" >&2; exit 1; }
quiet() {
  local rc=0
  "$@" >/dev/null 2>&1 || rc=$?
  return "$rc"
}
# Always address the runner-local socket, with an empty client config outside pull.
unset DOCKER_HOST DOCKER_CONTEXT DOCKER_CONFIG DOCKER_TLS_VERIFY DOCKER_CERT_PATH
readonly pull_config="$RUNNER_TEMP/$name-docker-auth"
config="$RUNNER_TEMP/$name-docker-empty"
dock() { docker --config "$config" --host unix:///var/run/docker.sock "$@"; }

stage=preflight
trap 'note "FAIL: ${stage} (line $LINENO, exit $?; raw output omitted)" >&2' ERR

verify_digest() {
  local ref=$1
  local platform digests
  platform=$(dock image inspect --format '{{.Os}}/{{.Architecture}}' "$ref" 2>/dev/null)
  digests=$(dock image inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' "$ref" 2>/dev/null)
  [[ $platform == linux/amd64 ]] || fail 'wrong image platform'
  # The Engine may canonicalize docker.io/library/postgres to postgres.
  grep -Fxq -- "${ref#docker.io/library/}" <<< "$digests" ||
    grep -Fxq -- "$ref" <<< "$digests" || fail 'image RepoDigest mismatch'
}

verify_app() {
  local ref=$1 rev=$2 tree=$3 run=$4 labels
  verify_digest "$ref"
  labels=$(dock image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}} {{index .Config.Labels "io.bizamiz.stage.tree"}} {{index .Config.Labels "io.bizamiz.stage.mode"}} {{index .Config.Labels "io.bizamiz.stage.run"}}' "$ref" 2>/dev/null)
  [[ $labels == "$rev $tree gated $run" ]] || fail 'candidate provenance label mismatch'
  note "Verified $ref revision=$rev tree=$tree mode=gated run=$run"
}

pull() {
  note "Source SHA: $GITHUB_SHA"
  stage='isolated Docker client setup'
  umask 077
  config=$pull_config
  mkdir -- "$config" # Fail rather than reuse a pre-existing credential directory.
  trap 'rm -rf -- "$pull_config"' EXIT
  # An explicit file-auth entry prevents Docker from auto-selecting a host credential helper.
  printf '%s\n' '{"auths":{"ghcr.io":{}}}' > "$config/config.json"
  stage='fixed PostgreSQL image pull'
  quiet dock pull --platform linux/amd64 "$pg"
  verify_digest "$pg"
  note "Verified PostgreSQL image $pg platform=linux/amd64"
  stage='read-only GHCR login and two immutable pulls'
  [[ -n ${GHCR_READ_TOKEN:-} && -n ${GITHUB_ACTOR:-} ]] || fail 'missing package-read authorization'
  printf '%s\n' "$GHCR_READ_TOKEN" | quiet dock login ghcr.io --username "$GITHUB_ACTOR" --password-stdin
  unset GHCR_READ_TOKEN
  quiet dock pull --platform linux/amd64 "$old"
  quiet dock pull --platform linux/amd64 "$new"
  stage='exact candidate provenance'
  verify_app "$old" bbaba046893eee9c3f54117b48971f4bacf54efb 0ff733e0a7b4b40637e442019647b6aecd85bc0f 52158612601:1
  verify_app "$new" 5e2da82a9321f9d1879fb118d75fbd0a4301df64 234b6ed3320ca9fd17df8af86b6890f97f6b11bb 52515159264:1
}

# Discover only resources bearing this attempt's owner label; never prune the runner.
owned() {
  if [[ $1 == container ]]; then
    dock container ls --all --quiet --filter "label=$label" 2>/dev/null
  else
    dock "$1" ls --quiet --filter "label=$label" 2>/dev/null
  fi
}

cleanup() {
  local kind ids id failed=0
  for kind in container volume network; do
    if ! ids=$(owned "$kind"); then
      failed=1
      continue
    fi
    for id in $ids; do
      if [[ $kind == container ]]; then
        quiet dock container rm --force --volumes "$id" || failed=1
      else
        quiet dock "$kind" rm "$id" || failed=1
      fi
    done
  done
  for kind in container volume network; do
    ids=$(owned "$kind") || failed=1
    [[ -z $ids ]] || failed=1
  done
  rm -rf -- "$pull_config" || failed=1
  if (( failed )); then
    note 'FAIL: could not verify removal of all run-owned resources and pull credentials.' >&2
    return 1
  fi
  note 'Cleanup verified: no run-owned container, volume, network or pull credentials remain.'
}

# Both write and read commands are executed inside the known DB, never via a host URL.
psql_local() {
  dock exec -i "$db" psql -X -U postgres -d "$db_name" -v ON_ERROR_STOP=1 -Atq "$@" 2>/dev/null
}
read_db() {
  dock exec -e 'PGOPTIONS=-c default_transaction_read_only=on -c statement_timeout=5000' \
    "$db" psql -X -U postgres -d "$db_name" -v ON_ERROR_STOP=1 -Atq -c "$1" 2>/dev/null
}

assert_network() {
  local info
  info=$(dock container inspect --format '{{.HostConfig.NetworkMode}} {{len .NetworkSettings.Networks}} {{len .HostConfig.PortBindings}}' "$1" 2>/dev/null)
  [[ $info == "$network 1 0" ]] || fail 'container network or port assignment is not isolated'
}

wait_for_postgres() {
  local end=$((SECONDS + 75))
  until quiet timeout 5s docker --config "$config" --host unix:///var/run/docker.sock \
      exec "$db" pg_isready -h 127.0.0.1 -U postgres -d "$db_name"; do
    (( SECONDS < end )) || fail 'disposable PostgreSQL did not reach TCP readiness'
    sleep 2
  done
  [[ $(read_db "SELECT current_database() || ':' || current_user || ':' || (current_setting('server_version_num')::int / 10000)") == "${db_name}:postgres:16" ]] ||
    fail 'unexpected disposable database identity or major version'
}

start_app() {
  local container=$1 ref=$2 end
  quiet dock run --detach --pull never --name "$container" --label "$label" --network "$network" \
    --dns 127.0.0.1 --security-opt no-new-privileges --memory 2g \
    --env "DATABASE_URL=postgres://postgres:$db_password@$db:5432/$db_name" \
    --env "APP_DB_PASSWORD=$runtime_password" --env "JWT_SECRET=$jwt_secret" \
    --env DEPLOYMENT_ROLE=site --env BIND_ADDR=127.0.0.1 --env NEXT_TELEMETRY_DISABLED=1 "$ref"
  assert_network "$container"
  end=$((SECONDS + 150))
  until quiet dock exec --user node "$container" node -e '
    fetch("http://127.0.0.1:3000/api/health", {redirect:"error", signal:AbortSignal.timeout(3000)})
      .then(async r => { if (r.status !== 200 || (await r.json()).ok !== true) process.exitCode = 1; })
      .catch(() => { process.exitCode = 1; });'; do
    [[ $(dock container inspect --format '{{.State.Running}}' "$container" 2>/dev/null) == true ]] ||
      fail 'candidate stopped before reaching health'
    (( SECONDS < end )) || fail 'candidate did not serve healthy HTTP in time'
    sleep 2
  done
  note "Health OK: $stage"
}

seed() {
  local hash
  hash=$(dock exec --user node --env "COMPAT_PASSWORD=$manager_password" "$name-baseline" \
    node -e 'process.stdout.write(require("bcryptjs").hashSync(process.env.COMPAT_PASSWORD, 10));' 2>/dev/null)
  [[ ${#hash} == 60 && $hash == "\$2b\$10\$"* ]] || fail 'unexpected fixture password hash format'
  psql_local -v "biz=$biz_id" -v "loc=$loc_id" -v "case_id=$case_id" -v "subject=$subject" \
    -v "email=$manager_email" -v "pass_hash=$hash" >/dev/null <<'SQL'
BEGIN;
INSERT INTO businesses (id, name, slug, subdomain)
VALUES (:'biz', 'Disposable compatibility tenant', 'compat-ci', 'compat-ci');
INSERT INTO locations (id, business_id, name) VALUES (:'loc', :'biz', 'Compatibility fixture');
WITH identity AS (
  INSERT INTO platform_users (email, password_hash, full_name)
  VALUES (:'email', :'pass_hash', 'Synthetic CRM manager') RETURNING id
), member AS (
  INSERT INTO users (business_id, location_id, platform_user_id, role, full_name, email, password_hash)
  SELECT :'biz', :'loc', id, 'manager', 'Synthetic CRM manager', :'email', :'pass_hash' FROM identity RETURNING id
)
INSERT INTO user_locations (user_id, location_id) SELECT id, :'loc' FROM member;
INSERT INTO crm_cases (id, business_id, subject, body)
VALUES (:'case_id', :'biz', :'subject', 'Synthetic sentinel; never user data');
COMMIT;
SQL
}

ledger() {
  local filter=''
  [[ ${1:-} != before-0346 ]] || filter="WHERE filename <> '$migration'"
  read_db "SELECT COALESCE(jsonb_agg(to_jsonb(m) ORDER BY filename), '[]'::jsonb)::text FROM public.schema_migrations m $filter"
}
records() {
  read_db "SELECT jsonb_build_array(
    (SELECT to_jsonb(b) FROM businesses b WHERE id = '$biz_id'),
    (SELECT to_jsonb(l) FROM locations l WHERE id = '$loc_id'),
    (SELECT to_jsonb(c) FROM crm_cases c WHERE id = '$case_id'))::text"
}
assert_0346() {
  [[ $(read_db "SELECT count(*) FROM public.schema_migrations WHERE filename LIKE '0346%' ") == 1 &&
     $(read_db "SELECT count(*) FROM public.schema_migrations WHERE filename = '$migration' AND checksum = '$checksum'") == 1 &&
     $(read_db "SELECT count(*) FROM pg_catalog.pg_class WHERE oid = to_regclass('public.ai_standing_action_grants') AND relkind = 'r'") == 1 ]] ||
    fail '0346 ledger entry/checksum or additive table missing or unexpected'
}

crm_read() {
  # Real password login; cookie is the server-issued session. No auth flags,
  # signed test token, policy changes, redirects, provider, or public socket.
  quiet dock exec -i --user node --env "COMPAT_EMAIL=$manager_email" --env "COMPAT_PASSWORD=$manager_password" \
    --env "COMPAT_BIZ=$biz_id" --env "COMPAT_CASE=$case_id" --env "COMPAT_SUBJECT=$subject" \
    "$name-rollback" node - <<'JS'
const base = "http://127.0.0.1:3000";
const url = `${base}/api/crm/cases/${process.env.COMPAT_CASE}`;
const request = (url, opts = {}) => fetch(url, { redirect: "manual", signal: AbortSignal.timeout(8000), ...opts });
async function main() {
  const unauthenticated = await request(url);
  if (unauthenticated.status !== 401 || (await unauthenticated.json()).error !== "unauthorized") {
    throw new Error("expected CRM to require authentication");
  }
  const login = await request(`${base}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: base },
    body: JSON.stringify({ email: process.env.COMPAT_EMAIL, password: process.env.COMPAT_PASSWORD }),
  });
  if (login.status !== 200) throw new Error("login failed");
  const result = await login.json();
  const cookie = (login.headers.get("set-cookie") ?? "").split(";", 1)[0];
  if (result.business?.id !== process.env.COMPAT_BIZ || result.user?.role !== "manager" ||
      !/^pos_session=.+$/.test(cookie)) throw new Error("real session cookie not issued");
  const read = await request(url, { headers: { cookie } });
  if (read.status !== 200) throw new Error("CRM read failed");
  const record = (await read.json()).case;
  if (record?.id !== process.env.COMPAT_CASE || record.subject !== process.env.COMPAT_SUBJECT ||
      record.body !== "Synthetic sentinel; never user data" || record.status !== "open") {
    throw new Error("CRM sentinel mismatch");
  }
}
main().catch(() => { process.exitCode = 1; });
JS
}

finish_test() {
  local rc=$1
  trap - EXIT
  cleanup || rc=1
  exit "$rc"
}

run_test() {
  local db_password runtime_password jwt_secret manager_password before after sentinel
  local kind ids
  trap 'finish_test "$?"' EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
  [[ ! -e $pull_config && ! -e $config && -z ${GHCR_READ_TOKEN:-} ]] ||
    fail 'pull credentials must not reach the test step'
  stage='fresh internal network and PostgreSQL volume'
  for kind in container volume network; do
    ids=$(owned "$kind")
    [[ -z $ids ]] || fail 'unexpected pre-existing run-owned resource'
  done
  quiet dock network create --driver bridge --internal --ipv6=false \
    --opt com.docker.network.bridge.gateway_mode_ipv4=isolated --label "$label" "$network"
  [[ $(dock network inspect --format '{{.Internal}} {{.EnableIPv6}} {{index .Options "com.docker.network.bridge.gateway_mode_ipv4"}}' "$network" 2>/dev/null) == 'true false isolated' ]] ||
    fail 'internal bridge isolation not confirmed'
  quiet dock volume create --driver local --label "$label" "$volume"
  db_password=$(tr -d '-' < /proc/sys/kernel/random/uuid)
  runtime_password=$(tr -d '-' < /proc/sys/kernel/random/uuid)
  manager_password=$(tr -d '-' < /proc/sys/kernel/random/uuid)
  jwt_secret="$(tr -d '-' < /proc/sys/kernel/random/uuid)$(tr -d '-' < /proc/sys/kernel/random/uuid)"
  stage='isolated PostgreSQL 16 start'
  quiet dock run --detach --pull never --name "$db" --label "$label" --network "$network" \
    --dns 127.0.0.1 --security-opt no-new-privileges --memory 1g \
    --mount "type=volume,source=$volume,target=/var/lib/postgresql/data" \
    --env "POSTGRES_PASSWORD=$db_password" --env "POSTGRES_DB=$db_name" "$pg"
  assert_network "$db"
  wait_for_postgres
  note 'Disposable PostgreSQL 16 identity and internal network confirmed.'

  stage='#1745 pre-0346 baseline startup'
  start_app "$name-baseline" "$old"
  stage='verify pre-0346 baseline and seed synthetic CRM case'
  [[ $(read_db "SELECT count(*) FROM public.schema_migrations WHERE filename = '0345_items_sale_price_rial.sql'") == 1 &&
     $(read_db "SELECT count(*) FROM public.schema_migrations WHERE filename LIKE '0346%'") == 0 &&
     $(read_db "SELECT to_regclass('public.ai_standing_action_grants') IS NULL") == t ]] ||
    fail 'database is not a pre-0346 baseline'
  seed
  [[ $(read_db "SELECT count(*) FROM crm_cases WHERE id = '$case_id' AND business_id = '$biz_id'") == 1 ]] ||
    fail 'missing synthetic CRM sentinel'
  before=$(ledger)
  sentinel=$(records)
  quiet dock container rm --force --volumes "$name-baseline"
  note 'Verified 0345 present, 0346 absent, synthetic fixture stored; baseline app removed.'

  stage='#1731 startup on same DB'
  start_app "$name-upgrade" "$new"
  stage='verify #1731 added only 0346 and preserved the fixture'
  assert_0346
  [[ $(ledger before-0346) == "$before" && $(records) == "$sentinel" ]] ||
    fail '#1731 modified prior migration ledger entries or synthetic records'
  after=$(ledger)
  quiet dock container rm --force --volumes "$name-upgrade"
  note "#1731 applied $migration exactly once (checksum=$checksum); prior ledger and fixture unchanged. Upgrade app removed."

  stage='#1745 rollback startup on the migrated DB'
  start_app "$name-rollback" "$old"
  stage='verify #1745 retained 0346, ledger and fixture before the HTTP check'
  assert_0346
  [[ $(ledger) == "$after" && $(records) == "$sentinel" ]] ||
    fail '#1745 startup changed the ledger or synthetic records'
  stage='#1745 real password login followed by read-only CRM HTTP GET'
  crm_read
  stage='verify ledger and fixture after the CRM check'
  assert_0346
  [[ $(ledger) == "$after" && $(records) == "$sentinel" ]] ||
    fail 'ledger or synthetic records changed during CRM smoke'
  note '#1745 served the exact CRM sentinel through a real manager session; ledger, 0346 table and fixture remained intact.'
  note 'Scope: fresh synthetic DB, one CRM GET, no schema downgrade, providers, staging, or production. Login itself creates a normal session.'
  note 'Checks succeeded; the job also requires verified cleanup.'
}

case "$mode" in
  pull) pull ;;
  test) run_test ;;
  cleanup) cleanup ;;
esac
