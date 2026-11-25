"""Install pilot schema objects on a disposable database.

Migration 0079 creates these schemas on every database that has been upgraded.
The fixtures keep working on older databases by creating the schema themselves
when it is missing, and they add the fictional provider tables that the runtime
never receives.
"""
from pathlib import Path


def install_schema(db, schema, runtime_file, fixture_file=None):
    directory = Path(__file__).parent
    present = db.execute('SELECT to_regnamespace(%s) IS NOT NULL', (schema,)).fetchone()[0]
    if not present:
        db.execute((directory / runtime_file).read_text(encoding='utf-8'))
    if fixture_file:
        db.execute((directory / fixture_file).read_text(encoding='utf-8'))
