from __future__ import annotations

import argparse
import json
import sys

from .client import ReleaseGateClient, ReleaseGateError
from .gate import evaluate_local, load_evaluation

def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="release-gate", description="Release Gate Python CLI")
    sub = parser.add_subparsers(dest="command", required=True)
    for name in ["check", "evaluate", "save", "report"]:
        cmd = sub.add_parser(name)
        cmd.add_argument("path", help="eval JSON path")
        cmd.add_argument("--api-url", default=None, help="Release Gate API base URL; check defaults to local")
        cmd.add_argument("--allow-conditional", choices=["true", "false"], default="true")
        if name == "save":
            cmd.add_argument("--draft", action="store_true")
    args = parser.parse_args(argv)
    payload = load_evaluation(args.path)
    try:
        if args.command == "check" and not args.api_url:
            result = evaluate_local(payload)
        else:
            client = ReleaseGateClient(args.api_url or "http://localhost:8787")
            if args.command in ("check", "evaluate"):
                result = client.evaluate(payload)
            elif args.command == "save":
                result = client.save(payload, draft=args.draft)
            else:
                print(client.report(payload))
                return 0
    except ReleaseGateError as exc:
        print(str(exc), file=sys.stderr)
        return 2
    print(json.dumps(result, indent=2))
    verdict = result.get("verdict") or (result.get("result") or {}).get("verdict") or (result.get("evaluation") or {}).get("verdict")
    if verdict == "PASS":
        return 0
    if verdict == "CONDITIONAL PASS" and args.allow_conditional == "true":
        return 0
    return 1

if __name__ == "__main__":
    raise SystemExit(main())
