#!/usr/bin/env python3
"""Fail-closed authorization gate for a pre-merge staging candidate.

Reads only GitHub REST API metadata for an existing, open, same-repository PR.
It never checks out, imports, or executes candidate code.

The required check names below are a trusted copy of the jobs in the default
branch's test.yml plus the container job in verify-shippables.yml. If those
workflows change job names, this script must be updated in the same reviewed
workflow PR; a mismatch fails closed.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import urllib.error
import urllib.request
from typing import Any, Callable, Dict, List, Tuple

GITHUB_ACTIONS_APP_ID = 15368
WORKFLOW_FILES = {
    "test": ".github/workflows/test.yml",
    "verify-shippables": ".github/workflows/verify-shippables.yml",
}
WORKFLOW_NAMES = {
    "test": "test",
    "verify-shippables": "verify-shippables",
}
REQUIRED_CHECKS: Dict[str, List[str]] = {
    "test": [
        "ESLint (noninteractive)",
        "type check",
        "unit tests",
        "production build",
        "integration tests (real database) 1/6",
        "integration tests (real database) 2/6",
        "integration tests (real database) 3/6",
        "integration tests (real database) 4/6",
        "integration tests (real database) 5/6",
        "integration tests (real database) 6/6",
        "API guard and permission tests",
        "data transfer engine (real database)",
        "design checks",
        "visual regression",
        "media E2E tests",
        "all checks passed",
    ],
    "verify-shippables": [
        "which shippables changed",
        "production container",
    ],
}

REPO_RE = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")
SHA_RE = re.compile(r"^[0-9a-f]{40}$")
PR_RE = re.compile(r"^[1-9][0-9]*$")


class GateError(RuntimeError):
    pass


def require(condition: bool, message: str) -> None:
    if not condition:
        raise GateError(message)


def normalize_json(value: Any) -> Any:
    return json.loads(json.dumps(value, sort_keys=True))


def api_fetch(path: str, token: str) -> Dict[str, Any]:
    base = os.environ.get("GITHUB_API_URL", "https://api.github.com").rstrip("/")
    url = path if path.startswith("http") else f"{base}{path}"
    headers = {
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "bizamiz-staging-candidate-gate",
    }
    if token:
        headers["Authorization"] = f"Bearer {token}"
    request = urllib.request.Request(url, headers=headers)
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            return json.load(response)
    except urllib.error.HTTPError as error:
        body = error.read(500).decode("utf-8", "replace")
        raise GateError(f"GitHub API {path} returned HTTP {error.code}: {body}") from error
    except (urllib.error.URLError, TimeoutError, OSError, json.JSONDecodeError) as error:
        raise GateError(f"GitHub API {path} failed: {error}") from error


def _list_or_fail(data: Dict[str, Any], key: str, path: str) -> List[Dict[str, Any]]:
    items = data.get(key)
    require(isinstance(items, list), f"{path}: response is missing list '{key}'")
    total = data.get("total_count")
    require(
        isinstance(total, int) and total == len(items),
        f"{path}: truncated or inconsistent total_count ({total!r} vs {len(items)}); refusing to continue",
    )
    return items


def _select_run(
    fetch: Callable[[str], Dict[str, Any]],
    repo: str,
    key: str,
    head_sha: str,
    head_ref: str,
    pr_number: int,
) -> Dict[str, Any]:
    path = (
        f"/repos/{repo}/actions/workflows/{key}.yml/runs"
        f"?head_sha={head_sha}&event=pull_request&per_page=100"
    )
    expected_path = WORKFLOW_FILES[key]
    expected_name = WORKFLOW_NAMES[key]
    workflow_meta = fetch(f"/repos/{repo}/actions/workflows/{key}.yml")
    require(
        workflow_meta.get("path") == expected_path
        and workflow_meta.get("name") == expected_name
        and workflow_meta.get("state") == "active",
        f"trusted workflow metadata for {expected_path} is unexpected",
    )
    workflow_id = workflow_meta.get("id")
    require(isinstance(workflow_id, int) and workflow_id > 0, f"{expected_path} has no workflow id")
    data = fetch(path)
    runs = _list_or_fail(data, "workflow_runs", path)
    matching: List[Dict[str, Any]] = []
    for run in runs:
        if (
            run.get("workflow_id") == workflow_id
            and run.get("name") == expected_name
            and run.get("path") == expected_path
            and run.get("event") == "pull_request"
            and run.get("head_sha") == head_sha
            and run.get("head_branch") == head_ref
            and isinstance(run.get("head_repository"), dict)
            and run["head_repository"].get("full_name") == repo
            and isinstance(run.get("repository"), dict)
            and run["repository"].get("full_name") == repo
        ):
            matching.append(run)
    require(
        len(matching) > 0,
        f"no {expected_name} pull_request workflow run exists on exact head {head_sha}",
    )
    matching.sort(key=lambda item: (int(item.get("run_number", 0)), int(item.get("id", 0))))
    run = matching[-1]
    pr_entries = run.get("pull_requests")
    require(
        isinstance(pr_entries, list)
        and any(entry.get("number") == pr_number for entry in pr_entries if isinstance(entry, dict)),
        f"{expected_name} run {run.get('id')} is not bound to PR #{pr_number}",
    )
    require(run.get("status") == "completed", f"{expected_name} run {run.get('id')} is not completed")
    require(run.get("conclusion") == "success", f"{expected_name} run {run.get('id')} conclusion is {run.get('conclusion')!r}")
    require(
        isinstance(run.get("check_suite_id"), int) and run["check_suite_id"] > 0,
        f"{expected_name} run {run.get('id')} has no check_suite_id",
    )
    return run


def validate_candidate(
    fetch: Callable[[str], Dict[str, Any]],
    repo: str,
    pr_number: str,
    head_sha: str,
    expected_default_branch: str = "main",
) -> Dict[str, Any]:
    require(isinstance(repo, str) and REPO_RE.match(repo) is not None, f"invalid repository: {repo!r}")
    require(isinstance(pr_number, str) and PR_RE.match(pr_number) is not None, "pr_number must be a positive integer")
    require(
        isinstance(head_sha, str) and SHA_RE.match(head_sha) is not None,
        "head_sha must be an exact lowercase 40-character Git SHA",
    )
    pr_id = int(pr_number)
    require(isinstance(expected_default_branch, str) and expected_default_branch != "", "expected default branch is required")

    repository = fetch(f"/repos/{repo}")
    require(
        repository.get("default_branch") == expected_default_branch,
        f"repository default branch is {repository.get('default_branch')!r}, expected {expected_default_branch!r}",
    )
    require(repository.get("full_name") == repo, "repository metadata does not match requested repository")

    pull = fetch(f"/repos/{repo}/pulls/{pr_id}")
    require(pull.get("state") == "open", f"PR #{pr_id} is not open")
    require(pull.get("draft") is False, f"PR #{pr_id} is a draft")
    require(pull.get("merged") is False, f"PR #{pr_id} is already merged")
    head = pull.get("head")
    base = pull.get("base")
    require(isinstance(head, dict) and isinstance(base, dict), "PR response is missing head/base")
    head_repo = head.get("repo")
    base_repo = base.get("repo")
    require(isinstance(head_repo, dict) and head_repo.get("full_name") == repo, "PR head is not from the same repository (fork refused)")
    require(isinstance(base_repo, dict) and base_repo.get("full_name") == repo, "PR base is not from the same repository")
    require(head.get("sha") == head_sha, f"live PR head is {head.get('sha')}, not requested {head_sha}; head moved")
    require(base.get("ref") == expected_default_branch, f"PR base ref is {base.get('ref')!r}, expected {expected_default_branch!r}")
    head_ref = head.get("ref")
    require(isinstance(head_ref, str) and head_ref != "", "PR head ref is missing")

    trusted_workflows: Dict[str, str] = {}
    for key, workflow_path in WORKFLOW_FILES.items():
        trusted = fetch(f"/repos/{repo}/contents/{workflow_path}?ref={expected_default_branch}")
        candidate = fetch(f"/repos/{repo}/contents/{workflow_path}?ref={head_sha}")
        require(trusted.get("type") == "file" and candidate.get("type") == "file", f"{workflow_path} is not a file")
        require(
            isinstance(trusted.get("sha"), str) and len(trusted["sha"]) == 40,
            f"{workflow_path} on {expected_default_branch} has no blob SHA",
        )
        require(
            candidate.get("sha") == trusted.get("sha"),
            f"candidate modifies {workflow_path}; trusted check provenance is invalid",
        )
        trusted_workflows[key] = trusted["sha"]

    runs: Dict[str, Dict[str, Any]] = {}
    for key in WORKFLOW_FILES:
        runs[key] = _select_run(fetch, repo, key, head_sha, head_ref, pr_id)

    check_data = fetch(f"/repos/{repo}/commits/{head_sha}/check-runs?per_page=100")
    all_checks = _list_or_fail(check_data, "check_runs", "check-runs")

    authorized_checks: List[Dict[str, Any]] = []
    for key, run in runs.items():
        suite_id = run["check_suite_id"]
        run_id = run.get("id")
        candidates = []
        for check in all_checks:
            if check.get("head_sha") != head_sha:
                continue
            suite = check.get("check_suite")
            app = check.get("app")
            if not isinstance(suite, dict) or suite.get("id") != suite_id:
                continue
            if not isinstance(app, dict) or app.get("id") != GITHUB_ACTIONS_APP_ID or app.get("slug") != "github-actions":
                continue
            if check.get("html_url") != f"https://github.com/{repo}/actions/runs/{run_id}/job/{check.get('id')}":
                continue
            candidates.append(check)
        by_name: Dict[str, List[Dict[str, Any]]] = {}
        for check in candidates:
            by_name.setdefault(str(check.get("name")), []).append(check)
        for required_name in REQUIRED_CHECKS[key]:
            matches = by_name.get(required_name, [])
            require(len(matches) == 1, f"{key}: required check {required_name!r} appears {len(matches)} times")
            check = matches[0]
            require(check.get("status") == "completed", f"{key}: required check {required_name!r} is {check.get('status')!r}")
            require(check.get("conclusion") == "success", f"{key}: required check {required_name!r} is {check.get('conclusion')!r}")
            require(isinstance(check.get("id"), int) and check["id"] > 0, f"{key}: check {required_name!r} has no id")
            authorized_checks.append(
                {
                    "workflow": key,
                    "workflowRunId": run_id,
                    "checkSuiteId": suite_id,
                    "id": check["id"],
                    "name": required_name,
                    "conclusion": "success",
                    "htmlUrl": check["html_url"],
                }
            )

    authorized_checks.sort(key=lambda item: (item["workflow"], item["name"]))
    authorization = {
        "version": 1,
        "repository": repo,
        "pullRequest": pr_id,
        "headSha": head_sha,
        "headRef": head_ref,
        "baseRef": base.get("ref"),
        "trustedWorkflows": trusted_workflows,
        "workflowRuns": {
            key: {
                "id": run.get("id"),
                "runAttempt": run.get("run_attempt"),
                "runNumber": run.get("run_number"),
                "checkSuiteId": run.get("check_suite_id"),
                "workflowPath": WORKFLOW_FILES[key],
                "conclusion": "success",
            }
            for key, run in sorted(runs.items())
        },
        "requiredChecks": authorized_checks,
    }
    return normalize_json(authorization)


def write_json(path: str, value: Any) -> None:
    with open(path, "w", encoding="utf-8") as handle:
        handle.write(json.dumps(value, indent=2, sort_keys=True) + "\n")


def main(argv: List[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", required=True)
    parser.add_argument("--pr-number", required=True)
    parser.add_argument("--head-sha", required=True)
    parser.add_argument("--expected-default-branch", default="main")
    parser.add_argument("--output", required=True)
    parser.add_argument("--expected-authorization")
    args = parser.parse_args(argv)

    try:
        token = os.environ.get("GITHUB_TOKEN", "")
        authorization = validate_candidate(
            lambda path: api_fetch(path, token),
            args.repo,
            args.pr_number,
            args.head_sha,
            args.expected_default_branch,
        )
        if args.expected_authorization:
            with open(args.expected_authorization, "r", encoding="utf-8") as handle:
                expected = normalize_json(json.load(handle))
            if authorization != expected:
                raise GateError(
                    "live authorization no longer matches the pre-build authorization "
                    "(head, check runs, trusted workflow blobs, or PR metadata changed)"
                )
        write_json(args.output, authorization)
        print(
            "AUTHORIZED PR #%s head %s: %d required checks passed across test + verify-shippables"
            % (authorization["pullRequest"], authorization["headSha"], len(authorization["requiredChecks"]))
        )
    except Exception as error:  # fail closed with a readable annotation
        print(f"::error title=Staging candidate refused::{error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
