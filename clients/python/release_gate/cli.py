from __future__ import annotations

import argparse
import json
import sys

from .client import ReleaseGateClient, ReleaseGateError
from .gate import evaluate_local, load_evaluation
from .policy import (
    apply_policy,
    build_receipt,
    load_policy,
    pr_comment_markdown,
    receipt_markdown,
    webhook_payload,
)


def _exit_code(verdict: str | None, allow_conditional: str) -> int:
    if verdict == "PASS":
        return 0
    if verdict == "CONDITIONAL PASS" and allow_conditional == "true":
        return 0
    return 1


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="release-gate", description="Release Gate Python CLI")
    sub = parser.add_subparsers(dest="command", required=True)
    for name in ["check", "evaluate", "save", "report", "receipt", "pr-comment", "webhook"]:
        cmd = sub.add_parser(name)
        cmd.add_argument("path", help="eval JSON path")
        cmd.add_argument("--policy", default=None, help="policy YAML/JSON path (policy-as-code)")
        cmd.add_argument("--api-url", default=None, help="Release Gate API base URL; check defaults to local")
        cmd.add_argument("--allow-conditional", choices=["true", "false"], default="true")
        if name == "save":
            cmd.add_argument("--draft", action="store_true")
        if name == "receipt":
            cmd.add_argument("--format", choices=["json", "md"], default="json")
            cmd.add_argument("--generated-at", default=None, help="ISO timestamp (deterministic receipts)")
        if name == "webhook":
            cmd.add_argument("--url", default=None, help="intended webhook URL (dry-run only; nothing is sent)")
    args = parser.parse_args(argv)
    payload = load_evaluation(args.path)
    policy = load_policy(args.policy) if args.policy else None
    try:
        if args.command in ("receipt", "pr-comment", "webhook"):
            merged = apply_policy(payload, policy)
            result = evaluate_local(merged)
            if args.command == "receipt":
                receipt = build_receipt(merged, result, generated_at=args.generated_at)
                print(receipt_markdown(receipt) if args.format == "md" else json.dumps(receipt, indent=2))
            elif args.command == "pr-comment":
                print(pr_comment_markdown(merged, result))
            else:
                body = webhook_payload(merged, result)
                if args.url:
                    body["targetUrl"] = args.url
                print(json.dumps(body, indent=2))
            return _exit_code(result.get("verdict"), args.allow_conditional)
        if args.command == "check" and not args.api_url:
            result = evaluate_local(payload, policy)
        else:
            client = ReleaseGateClient(args.api_url or "http://localhost:8787")
            merged = apply_policy(payload, policy)
            if args.command in ("check", "evaluate"):
                result = client.evaluate(merged)
            elif args.command == "save":
                result = client.save(merged, draft=args.draft)
            else:
                print(client.report(merged))
                return 0
    except (ReleaseGateError, ValueError) as exc:
        print(str(exc), file=sys.stderr)
        return 2
    print(json.dumps(result, indent=2))
    verdict = result.get("verdict") or (result.get("result") or {}).get("verdict") or (result.get("evaluation") or {}).get("verdict")
    return _exit_code(verdict, args.allow_conditional)


if __name__ == "__main__":
    raise SystemExit(main())
