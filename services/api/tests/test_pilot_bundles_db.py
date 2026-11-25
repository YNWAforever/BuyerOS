"""The pilot bundles must ship as a migration, not as fixture-only SQL."""
import psycopg

RUNTIME = (
    'campaign_pilot.libraries', 'campaign_pilot.history', 'campaign_pilot.dispatch_config',
    'campaign_pilot.deliveries', 'campaign_pilot.receipts', 'campaign_pilot.replies',
    'campaign_pilot.reply_assignments',
    'crm_pilot.connections', 'crm_pilot.company_snapshots', 'crm_pilot.match_reviews',
    'crm_pilot.deal_snapshots', 'crm_pilot.handoffs',
    'ops_pilot.feeds', 'ops_pilot.observations',
)
FICTIONAL = ('campaign_pilot.fake_provider_messages', 'crm_pilot.fake_deals', 'crm_pilot.fake_receipts')


def _alembic():
    from alembic.config import Config

    from tests.conftest import ALEMBIC_INI, SERVICE_ROOT

    config = Config(str(ALEMBIC_INI))
    config.set_main_option('script_location', str(SERVICE_ROOT / 'alembic'))
    return config


def test_upgrade_creates_the_pilot_tables_with_forced_row_level_security(migrated):
    with psycopg.connect(migrated) as db:
        version = db.execute('SELECT version_num FROM alembic_version').fetchone()[0]
        assert version == '0079_pilot_bundles'
        for table in RUNTIME:
            fences = db.execute('SELECT c.relrowsecurity, c.relforcerowsecurity FROM pg_class c '
                                'WHERE c.oid = to_regclass(%s)', (table,)).fetchone()
            assert fences == (True, True), table
        for table in FICTIONAL:
            assert db.execute('SELECT to_regclass(%s)', (table,)).fetchone()[0] is None, table


def test_downgrade_removes_the_bundles_and_upgrade_restores_them(isolated_migrated):
    from alembic import command

    config = _alembic()
    with psycopg.connect(isolated_migrated) as db:
        assert db.execute("SELECT to_regclass('ops_pilot.observations')").fetchone()[0] is not None
    command.downgrade(config, '0078_business_unit_review')
    with psycopg.connect(isolated_migrated) as db:
        for table in ('campaign_pilot.libraries', 'crm_pilot.handoffs', 'ops_pilot.feeds'):
            assert db.execute('SELECT to_regclass(%s)', (table,)).fetchone()[0] is None, table
    command.upgrade(config, 'head')
    with psycopg.connect(isolated_migrated) as db:
        for table in RUNTIME:
            assert db.execute('SELECT to_regclass(%s)', (table,)).fetchone()[0] is not None, table
