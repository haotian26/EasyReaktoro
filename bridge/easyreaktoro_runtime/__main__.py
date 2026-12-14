"""Headless front end for the same validation and jobs used by the app."""
import argparse
import json
import sys

from .api import Database, Simulation, Results


def main():
    parser = argparse.ArgumentParser(prog="easyreaktoro")
    subs = parser.add_subparsers(dest="command", required=True)
    for action in ["validate", "preview", "run", "search", "inspect", "check", "result"]:
        sub = subs.add_parser(action)
        if action == "result":
            sub.add_argument("folder")
            continue
        group = sub.add_mutually_exclusive_group()
        group.add_argument("--database", help="RTDB file, otherwise use the configured default")
        group.add_argument("--official", nargs=2, metavar=("GROUP", "NAME"))
        if action in ("search", "inspect"):
            sub.add_argument("text")
        elif action != "check":
            sub.add_argument("settings")
            sub.add_argument("--rebind", action="store_true", help="Use explicitly selected data despite a revision mismatch")
        if action == "run":
            sub.add_argument("--directory", required=True)
            sub.add_argument("--name")
    args = parser.parse_args()
    try:
        if args.command == "result":
            result = Results(args.folder)
            print(json.dumps(result.status, ensure_ascii=False))
            return 0 if result.complete else 1
        db = (Database.official(*args.official) if args.official else
              Database(args.database) if args.database else Database.default())
        if getattr(args, "rebind", False) and not (args.database or args.official):
            raise ValueError("Specify --database or --official when using --rebind.")
        if args.command == "check":
            out = db.check()
        elif args.command == "search":
            out = [r["name"] for r in db.search(args.text)]
        elif args.command == "inspect":
            out = db.inspect(args.text)
        else:
            sim = Simulation.load(args.settings, db, rebind=args.rebind)
            if args.command == "preview":
                points = iter(sim.preview())
                first = next(points)
                sys.stdout.write("[" + json.dumps(first, ensure_ascii=False, allow_nan=False))
                for point in points:
                    sys.stdout.write("," + json.dumps(point, ensure_ascii=False, allow_nan=False))
                print("]")
                return 0
            elif args.command == "run":
                out = sim.run(args.directory, name=args.name).status
            else:
                out = sim.validate()
        print(json.dumps(out, ensure_ascii=False, allow_nan=False))
        return int(args.command == "check" and any(x["severity"] == "error" for x in out))
    except Exception as exc:
        print(str(exc), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
