# -*- coding: utf-8 -*-
"""CLI: python -m social.cli status|rebuild|migrate [--apply]|show <person_id>."""
from __future__ import annotations

import argparse
import json
import sys

from .errors import SocialError
from .ledger import SocialStore
from .migrate import migrate_from_legacy


def _emit(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False, indent=2, sort_keys=True) + '\n')
    sys.stdout.flush()


def main(argv=None):
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding='utf-8')
        except Exception:
            pass
    parser = argparse.ArgumentParser(prog='python -m social.cli', description='Lysmor social state core CLI')
    parser.add_argument('--data-root', default=None, help='data root (default: LYSMOR_DATA_DIR / repo data)')
    sub = parser.add_subparsers(dest='command')
    sub.add_parser('status', help='show ledger/snapshot status')
    sub.add_parser('rebuild', help='rebuild snapshot.json deterministically from events.jsonl')
    mp = sub.add_parser('migrate', help='plan (default) or apply legacy migration')
    mp.add_argument('--apply', action='store_true', help='write the migration to state/social/')
    sp = sub.add_parser('show', help='show one person from the snapshot')
    sp.add_argument('person_id')
    args = parser.parse_args(argv)
    if not args.command:
        parser.print_help()
        return 2
    try:
        if args.command == 'status':
            out = SocialStore(args.data_root).status()
        elif args.command == 'rebuild':
            store = SocialStore(args.data_root)
            snap = store.rebuild_snapshot()
            out = {
                'rebuilt': True,
                'path': store.snapshot_path,
                'revision': snap['revision'],
                'digest': snap['digest'],
                'self': snap['self'],
                'owner_id': snap['owner_id'],
                'stats': snap['stats'],
            }
        elif args.command == 'migrate':
            out = migrate_from_legacy(args.data_root, apply=bool(args.apply))
        elif args.command == 'show':
            person = SocialStore(args.data_root).get_person(args.person_id)
            if person is None:
                sys.stderr.write('person not found: %s\n' % args.person_id)
                return 1
            out = person
        else:
            parser.print_help()
            return 2
    except SocialError as exc:
        sys.stderr.write('error: %s\n' % exc)
        return 2
    _emit(out)
    return 0


if __name__ == '__main__':
    sys.exit(main())
