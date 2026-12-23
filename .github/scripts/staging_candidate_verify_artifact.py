#!/usr/bin/env python3
"""Statically verify a built staging candidate Docker/OCI archive and record its provenance.

Runs only from the trusted default-branch workflow in a read-only job with no
candidate checkout and no credentials beyond GitHub metadata reads. It never
loads, extracts, imports, or executes candidate code.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import posixpath
import re
import sys
import tarfile
from datetime import datetime, timezone
from typing import Any, Dict, Iterable, List, Tuple

SHA_RE = re.compile(r"^[0-9a-f]{40}$")
BLOB_RE = re.compile(r"^blobs/sha256/([0-9a-f]{64})$")
IMAGE_MANIFEST_TYPES = {
    "application/vnd.docker.distribution.manifest.v2+json",
    "application/vnd.oci.image.manifest.v1+json",
}
EXPECTED_LABELS = (
    "org.opencontainers.image.source",
    "org.opencontainers.image.revision",
    "org.opencontainers.image.version",
)


class VerificationError(RuntimeError):
    pass


def require(condition: bool, message: str) -> None:
    if not condition:
        raise VerificationError(message)


def safe_member_name(name: str) -> str:
    require(isinstance(name, str) and name != "", "archive member has an empty name")
    require(not name.startswith("/"), f"archive member is absolute: {name!r}")
    normalized = posixpath.normpath(name)
    require(
        normalized not in ("", ".", "..") and not normalized.startswith("../"),
        f"archive member escapes root: {name!r}",
    )
    require("\\" not in name, f"archive member has backslash: {name!r}")
    return normalized


def sha256_stream(handle) -> str:
    digest = hashlib.sha256()
    while True:
        chunk = handle.read(1024 * 1024)
        if not chunk:
            break
        digest.update(chunk)
    return digest.hexdigest()


def sha256_file(path: str) -> str:
    with open(path, "rb") as handle:
        return sha256_stream(handle)


def infer_short_sha(head_sha: str) -> str:
    return head_sha[:7]


def expected_tag(pr_number: int, head_sha: str) -> str:
    return f"bizamiz-staging-candidate:pr-{pr_number}-{head_sha}"


def expected_version(pr_number: int, head_sha: str) -> str:
    return f"staging-candidate-pr-{pr_number}-{head_sha[:7]}"


def verify_archive(
    archive_path: str,
    repo: str,
    pr_number: int,
    head_sha: str,
) -> Dict[str, Any]:
    require(SHA_RE.match(head_sha) is not None, "head_sha must be a lowercase 40-character Git SHA")
    require(os.path.isfile(archive_path), f"archive not found: {archive_path}")
    archive_bytes = os.path.getsize(archive_path)
    require(archive_bytes > 0, "archive is empty")
    archive_sha256 = sha256_file(archive_path)

    members: Dict[str, tarfile.TarInfo] = {}
    try:
        with tarfile.open(archive_path, mode="r:*") as archive:
            for member in archive.getmembers():
                name = safe_member_name(member.name)
                require(
                    member.isreg() or member.isdir(),
                    f"unsupported archive member type for {name!r}",
                )
                if member.isdir():
                    continue
                require(name not in members, f"duplicate archive member: {name!r}")
                members[name] = member

            for required in ("manifest.json", "index.json", "oci-layout"):
                require(required in members, f"archive is missing {required}")

            manifest_file = json.loads(archive.extractfile("manifest.json").read().decode("utf-8"))
            require(isinstance(manifest_file, list) and len(manifest_file) == 1, "manifest.json must describe exactly one image")
            image_entry = manifest_file[0]
            require(isinstance(image_entry, dict), "manifest.json entry is not an object")
            repo_tags = image_entry.get("RepoTags")
            layers = image_entry.get("Layers")
            config_path = image_entry.get("Config")
            tag = expected_tag(pr_number, head_sha)
            require(
                isinstance(repo_tags, list) and repo_tags == [tag],
                f"image tags are {repo_tags!r}, expected exactly [{tag!r}]",
            )
            require(isinstance(config_path, str), "manifest.json has no config path")
            config_path = safe_member_name(config_path)
            config_match = BLOB_RE.match(config_path)
            require(config_match is not None, f"config path is not a sha256 blob: {config_path!r}")
            require(config_path in members, f"config blob missing from archive: {config_path}")
            config_bytes = archive.extractfile(config_path).read()
            require(len(config_bytes) < 10 * 1024 * 1024, "image config is unreasonably large")
            config_hex = hashlib.sha256(config_bytes).hexdigest()
            require(config_hex == config_match.group(1), "config blob digest does not match its path")
            config = json.loads(config_bytes.decode("utf-8"))
            require(isinstance(config, dict), "image config is not an object")

            require(config.get("os") == "linux", f"image OS is {config.get('os')!r}, expected 'linux'")
            require(config.get("architecture") == "amd64", f"image architecture is {config.get('architecture')!r}, expected 'amd64'")
            inner = config.get("config")
            require(isinstance(inner, dict), "image config has no runtime config object")
            env_entries = inner.get("Env") or []
            require(isinstance(env_entries, list), "image config Env is not a list")
            short_sha = infer_short_sha(head_sha)
            app_sha_entries = [value for value in env_entries if isinstance(value, str) and value.startswith("APP_IMAGE_SHA=")]
            require(
                app_sha_entries == [f"APP_IMAGE_SHA={short_sha}"],
                f"image config APP_IMAGE_SHA is {app_sha_entries!r}, expected APP_IMAGE_SHA={short_sha}",
            )
            labels = inner.get("Labels") or {}
            require(isinstance(labels, dict), "image config Labels is not an object")
            expected_labels = {
                "org.opencontainers.image.source": f"https://github.com/{repo}",
                "org.opencontainers.image.revision": head_sha,
                "org.opencontainers.image.version": expected_version(pr_number, head_sha),
            }
            for key, expected_value in expected_labels.items():
                require(labels.get(key) == expected_value, f"label {key!r} is {labels.get(key)!r}, expected {expected_value!r}")

            rootfs = config.get("rootfs")
            diff_ids = rootfs.get("diff_ids") if isinstance(rootfs, dict) else None
            require(
                isinstance(layers, list) and len(layers) > 0,
                "manifest.json has no layers",
            )
            require(
                isinstance(diff_ids, list) and len(diff_ids) == len(layers),
                "image config rootfs.diff_ids count does not match manifest.json layers",
            )
            layer_digests: List[str] = []
            for index, layer_path in enumerate(layers):
                require(isinstance(layer_path, str), f"layer {index} path is not a string")
                layer_path = safe_member_name(layer_path)
                layer_match = BLOB_RE.match(layer_path)
                require(layer_match is not None, f"layer {index} is not a sha256 blob: {layer_path!r}")
                require(layer_path in members, f"layer {index} missing from archive: {layer_path}")
                layer_handle = archive.extractfile(layer_path)
                actual = sha256_stream(layer_handle)
                require(actual == layer_match.group(1), f"layer {index} digest does not match its path")
                layer_digests.append(f"sha256:{actual}")

            index_json = json.loads(archive.extractfile("index.json").read().decode("utf-8"))
            require(isinstance(index_json, dict), "index.json is not an object")
            descriptors = index_json.get("manifests")
            require(isinstance(descriptors, list) and len(descriptors) == 1, "index.json must contain exactly one image manifest")
            descriptor = descriptors[0]
            require(isinstance(descriptor, dict), "index.json descriptor is not an object")
            require(
                descriptor.get("mediaType") in IMAGE_MANIFEST_TYPES,
                f"unexpected image manifest mediaType: {descriptor.get('mediaType')!r}",
            )
            platform = descriptor.get("platform")
            require(
                isinstance(platform, dict) and platform.get("os") == "linux" and platform.get("architecture") == "amd64",
                f"unexpected manifest platform: {platform!r}",
            )
            manifest_digest = descriptor.get("digest")
            require(isinstance(manifest_digest, str) and manifest_digest.startswith("sha256:"), "index descriptor has no sha256 digest")
            manifest_hex = manifest_digest.split(":", 1)[1]
            manifest_path = f"blobs/sha256/{manifest_hex}"
            require(manifest_path in members, f"image manifest blob missing: {manifest_path}")
            manifest_bytes = archive.extractfile(manifest_path).read()
            require(hashlib.sha256(manifest_bytes).hexdigest() == manifest_hex, "image manifest digest does not match index.json")
            image_manifest = json.loads(manifest_bytes.decode("utf-8"))
            require(isinstance(image_manifest, dict), "image manifest is not an object")
            manifest_config = image_manifest.get("config")
            require(
                isinstance(manifest_config, dict) and manifest_config.get("digest") == f"sha256:{config_hex}",
                "image manifest config digest does not match the verified config blob",
            )
            manifest_layers = image_manifest.get("layers")
            require(isinstance(manifest_layers, list), "image manifest has no layers list")
            manifest_layer_digests = [layer.get("digest") for layer in manifest_layers if isinstance(layer, dict)]
            require(
                manifest_layer_digests == layer_digests,
                "image manifest layers do not match manifest.json layers",
            )
    except tarfile.TarError as error:
        raise VerificationError(f"archive is not a readable tar: {error}") from error

    return {
        "archive": {
            "file": os.path.basename(archive_path),
            "sha256": archive_sha256,
            "bytes": archive_bytes,
        },
        "image": {
            "tag": tag,
            "os": "linux",
            "architecture": "amd64",
            "manifestDigest": manifest_digest,
            "configDigest": f"sha256:{config_hex}",
            "appImageSha": infer_short_sha(head_sha),
            "revision": head_sha,
            "source": f"https://github.com/{repo}",
            "labels": {key: expected_labels[key] for key in EXPECTED_LABELS},
            "layerCount": len(layer_digests),
        },
    }


def build_manifest(
    verified: Dict[str, Any],
    authorization: Dict[str, Any],
    repo: str,
    pr_number: int,
    head_sha: str,
    workflow_run_id: int,
    workflow_run_attempt: int,
    workflow_commit: str,
    workflow_ref: str,
    server_url: str,
    image_artifact: str,
    authorization_artifact: str,
    manifest_artifact: str,
) -> Dict[str, Any]:
    require(SHA_RE.match(workflow_commit) is not None, "workflow commit is not a full Git SHA")
    require(workflow_run_id > 0 and workflow_run_attempt > 0, "workflow run id/attempt must be positive")
    require(
        authorization.get("repository") == repo
        and authorization.get("pullRequest") == pr_number
        and authorization.get("headSha") == head_sha,
        "authorization does not belong to this repository/PR/head",
    )
    require(
        workflow_ref == f"{repo}/.github/workflows/staging-candidate.yml@refs/heads/main",
        f"workflow ref is not trusted main workflow: {workflow_ref!r}",
    )
    base = server_url.rstrip("/")
    return {
        "schemaVersion": 1,
        "kind": "bizamiz-staging-candidate",
        "warning": "STAGING PREVIEW ONLY - not a production release. Never promote, push to latest, or deploy to production from this manifest.",
        "repository": repo,
        "pullRequest": pr_number,
        "candidateHeadSha": head_sha,
        "shortSha": infer_short_sha(head_sha),
        "authorization": authorization,
        "workflow": {
            "name": "staging-candidate",
            "path": ".github/workflows/staging-candidate.yml",
            "trustedCommit": workflow_commit,
            "ref": workflow_ref,
            "runId": workflow_run_id,
            "runAttempt": workflow_run_attempt,
            "runUrl": f"{base}/{repo}/actions/runs/{workflow_run_id}",
        },
        "artifacts": {
            "image": {"name": image_artifact, "file": "staging-candidate.docker.tar"},
            "authorization": {"name": authorization_artifact, "file": "authorization.json"},
            "manifest": {"name": manifest_artifact, "file": "candidate-manifest.json"},
        },
        "artifact": verified["archive"],
        "image": verified["image"],
        "verification": {
            "gate": "exact live PR head and trusted CI checks rechecked",
            "archive": "static content-addressed blobs verified; candidate code not loaded or executed",
            "verifiedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        },
        "handoff": {
            "destination": "private disposable staging preview only; no DNS/TLS ingress",
            "requiresSeparateApproval": True,
            "productionEligible": False,
            "imageLoadedLocallyOnly": True,
            "composeBase": "deploy/demo/compose.yaml",
            "composeOverride": "deploy/staging-candidate/compose.preview.yaml",
            "pullPolicy": "never",
            "ingressAllowed": False,
            "demoPolicyAndCleanupRequiredBeforeIngress": True,
            "providerIsolation": "Docker internal network with gateway_mode_ipv4=isolated is the containment; deploy/staging-candidate/verify-no-egress.mjs run inside candidate containers is supporting evidence only (candidate node could fake it) unless run from a trusted host or separately pinned trusted image. Require trusted host-side network verification before start. No claim is made that providers are blocked until that check passes on the real host.",
        },
    }


def append_summary(manifest: Dict[str, Any]) -> None:
    path = os.environ.get("GITHUB_STEP_SUMMARY")
    if not path:
        return
    artifact = manifest["artifact"]
    image = manifest["image"]
    lines = [
        "## Staging candidate ready (staging preview only)",
        "",
        f"- **PR:** #{manifest['pullRequest']} at exact head `{manifest['candidateHeadSha']}`",
        f"- **Workflow run:** {manifest['workflow']['runUrl']}",
        f"- **Image archive:** `{artifact['file']}` (`{artifact['bytes']}` bytes)",
        f"- **Archive SHA-256:** `{artifact['sha256']}`",
        f"- **Image manifest digest:** `{image['manifestDigest']}`",
        f"- **Image config digest:** `{image['configDigest']}`",
        f"- **Local load tag:** `{image['tag']}`",
        "",
        "> Image identity is store-aware: classic Docker image stores report the config digest as the image ID; "
        "modern containerd image stores report the manifest digest as the image ID and descriptor/RepoDigests. "
        "Use `deploy/staging-candidate/preview_gate.py` to verify the store-appropriate identity plus labels and APP_IMAGE_SHA.",
        ">",
        "> Staging preview only. No registry package was published, no production tag or deployment was touched. "
        "Deploy only to an isolated staging preview after separate approval.",
        "",
    ]
    with open(path, "a", encoding="utf-8") as handle:
        handle.write("\n".join(lines))


def main(argv: List[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", required=True)
    parser.add_argument("--authorization", required=True)
    parser.add_argument("--repo", required=True)
    parser.add_argument("--pr-number", required=True, type=int)
    parser.add_argument("--head-sha", required=True)
    parser.add_argument("--workflow-run-id", required=True, type=int)
    parser.add_argument("--workflow-run-attempt", required=True, type=int)
    parser.add_argument("--workflow-commit", required=True)
    parser.add_argument("--workflow-ref", required=True)
    parser.add_argument("--server-url", default="https://github.com")
    parser.add_argument("--image-artifact", required=True)
    parser.add_argument("--authorization-artifact", required=True)
    parser.add_argument("--manifest-artifact", required=True)
    parser.add_argument("--output", required=True)
    args = parser.parse_args(argv)

    try:
        with open(args.authorization, "r", encoding="utf-8") as handle:
            authorization = json.load(handle)
        verified = verify_archive(args.archive, args.repo, args.pr_number, args.head_sha)
        manifest = build_manifest(
            verified,
            authorization,
            args.repo,
            args.pr_number,
            args.head_sha,
            args.workflow_run_id,
            args.workflow_run_attempt,
            args.workflow_commit,
            args.workflow_ref,
            args.server_url,
            args.image_artifact,
            args.authorization_artifact,
            args.manifest_artifact,
        )
        with open(args.output, "w", encoding="utf-8") as handle:
            handle.write(json.dumps(manifest, indent=2, sort_keys=True) + "\n")
        append_summary(manifest)
        print(
            "VERIFIED staging candidate PR #%s head %s archive=%s manifestDigest=%s configDigest=%s"
            % (
                manifest["pullRequest"],
                manifest["candidateHeadSha"],
                manifest["artifact"]["sha256"],
                manifest["image"]["manifestDigest"],
                manifest["image"]["configDigest"],
            )
        )
    except Exception as error:  # fail closed with a readable annotation
        print(f"::error title=Staging candidate artifact refused::{error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
