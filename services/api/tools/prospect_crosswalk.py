"""Dry-run and review prospect associations on a designated local PostgreSQL copy."""
import argparse
import asyncio
import json
import os
from pathlib import Path
import re
import sys
from urllib.parse import urlsplit
from uuid import UUID

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import create_async_engine
from starlette.requests import Request

from buyeros_api.api.auth import get_principal
from buyeros_api.api.deps import async_database_url
from buyeros_api.api.errors import ApiError
from buyeros_api.services.prospect_crosswalk import ReviewedBatch, WithdrawalBatch, manifest, run_batch
from tools.reconcile_staff_membership import unique_keys


def copy_url(value):
    url = urlsplit(value)
    if (url.scheme not in ('postgresql','postgres') or url.hostname not in ('127.0.0.1','::1','localhost') or
            url.username != 'buyeros_api' or url.query or url.fragment or
            not re.fullmatch(r'/buyeros_test_crosswalk_[a-zA-Z0-9_]+', url.path)):
        raise ValueError('expected the runtime login on a disposable crosswalk copy')
    return async_database_url(url._replace(scheme='postgresql').geturl())


async def execute(args):
    url = copy_url(os.environ.get('BUYEROS_CROSSWALK_DATABASE_URL', ''))
    token = os.environ.get('BUYEROS_CROSSWALK_REVIEWER_TOKEN', '')
    request = Request({'type':'http', 'headers':[(b'authorization', f'Bearer {token}'.encode())]})
    principal = await get_principal(request)
    engine = create_async_engine(url)
    try:
        if args.action == 'manifest':
            return await manifest(engine, args.workspace, principal)
        if args.review.stat().st_size > 1024 * 1024:
            raise ValueError('review file too large')
        data = json.loads(args.review.read_text(encoding='utf-8-sig'), object_pairs_hook=unique_keys)
        reverse = args.action == 'reverse'
        batch = (WithdrawalBatch if reverse else ReviewedBatch).model_validate(data)
        return await run_batch(engine, batch, principal, reverse=reverse)
    finally:
        await engine.dispose()


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='action', required=True)
    commands.add_parser('manifest', help='read eligible projects and reconcile prospect counts').add_argument('--workspace', type=UUID, required=True)
    for name, help_text in [('apply','confirm selected exact matches'), ('reverse','withdraw selected associations by receipt')]:
        commands.add_parser(name, help=help_text).add_argument('--review', type=Path, required=True)
    args = parser.parse_args(argv)
    try:
        if sys.platform == 'win32':
            asyncio.set_event_loop_policy(asyncio.WindowsSelectorEventLoopPolicy())
        result = asyncio.run(execute(args))
    except ApiError as exc:
        print(json.dumps({'error': exc.code}), file=sys.stderr)
        return 2
    except (ValueError, OSError):
        print('Invalid local copy or review input.', file=sys.stderr)
        return 2
    except SQLAlchemyError:
        print('Database operation interrupted. Inspect the copy and retry the same review file.', file=sys.stderr)
        return 2
    print(json.dumps(result, ensure_ascii=True, indent=2))
    return int(any(row.get('status') == 'refused' for row in result['rows']))


if __name__ == '__main__':
    raise SystemExit(main())
