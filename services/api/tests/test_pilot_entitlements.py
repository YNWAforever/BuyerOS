"""Pilot bundle entitlements come from exact configuration, never inference."""
import pytest

from buyeros_api.services import pilot_entitlements
from uuid import uuid4

WS, PROJECT, UNIT, CONNECTION = (uuid4() for _ in range(4))


def test_project_pairs_reads_the_exact_workspace_and_project():
    assert pilot_entitlements.project_pairs(f'{WS}:{PROJECT}') == frozenset({(WS, PROJECT)})
    assert pilot_entitlements.project_pairs(f'{WS}:{PROJECT} , {PROJECT}:{WS}') == frozenset(
        {(WS, PROJECT), (PROJECT, WS)})
    assert pilot_entitlements.project_pairs(None) == frozenset()
    assert pilot_entitlements.project_pairs(' ') == frozenset()


def test_scoped_pairs_keep_the_unit_and_connection():
    assert pilot_entitlements.scoped_pairs(f'{WS}:{PROJECT}:{UNIT}:{CONNECTION}') == {
        (WS, PROJECT): (UNIT, CONNECTION)}


def test_unit_access_workspaces_are_exact_ids():
    assert pilot_entitlements.workspaces(f'{WS},{PROJECT}') == frozenset({WS, PROJECT})
    assert pilot_entitlements.workspaces(None) == frozenset()


@pytest.mark.parametrize('call,value', [
    pytest.param(pilot_entitlements.project_pairs, 'not-a-uuid:also-not', id='invalid-project-ids'),
    pytest.param(pilot_entitlements.project_pairs, f'{WS}', id='missing-project'),
    pytest.param(pilot_entitlements.project_pairs, f'{WS}:{PROJECT}:{UNIT}', id='extra-project-field'),
    pytest.param(pilot_entitlements.scoped_pairs, f'{WS}:{PROJECT}', id='missing-unit-and-connection'),
    pytest.param(pilot_entitlements.scoped_pairs, f'{WS}:{PROJECT}:{UNIT}:nope', id='invalid-connection'),
    pytest.param(pilot_entitlements.scoped_pairs, f'{WS}:{PROJECT}:{UNIT}:{CONNECTION},{WS}:{PROJECT}:{UNIT}:{CONNECTION}',
                 id='duplicate-scoped-project'),
    pytest.param(pilot_entitlements.workspaces, 'not-a-uuid', id='invalid-workspace'),
])
def test_malformed_entitlements_are_refused(call, value):
    with pytest.raises(ValueError):
        call(value)


def test_app_publishes_configured_entitlements(monkeypatch):
    from buyeros_api.api.app import create_app
    from buyeros_api.settings import get_settings

    monkeypatch.setenv('BUYEROS_CAMPAIGN_PROJECTS', f'{WS}:{PROJECT}')
    monkeypatch.setenv('BUYEROS_CRM_PROJECTS', f'{WS}:{PROJECT}:{UNIT}:{CONNECTION}')
    monkeypatch.setenv('BUYEROS_ORDER_FINANCE_PROJECTS', f'{WS}:{PROJECT}:{UNIT}:{CONNECTION}')
    monkeypatch.setenv('BUYEROS_UNIT_ACCESS_WORKSPACES', f'{WS}')
    get_settings.cache_clear()
    try:
        app = create_app()
        assert app.state.campaign_projects == frozenset({(WS, PROJECT)})
        assert app.state.crm_matching_projects == {(WS, PROJECT): (UNIT, CONNECTION)}
        assert app.state.order_finance_projects == {(WS, PROJECT): (UNIT, CONNECTION)}
        assert app.state.unit_access_workspaces == frozenset({WS})
    finally:
        get_settings.cache_clear()


def test_default_app_grants_no_bundle(monkeypatch):
    from buyeros_api.api.app import create_app
    from buyeros_api.settings import get_settings

    for name in ('BUYEROS_CAMPAIGN_PROJECTS', 'BUYEROS_CRM_PROJECTS',
                 'BUYEROS_ORDER_FINANCE_PROJECTS', 'BUYEROS_UNIT_ACCESS_WORKSPACES'):
        monkeypatch.delenv(name, raising=False)
    get_settings.cache_clear()
    try:
        app = create_app()
        assert not getattr(app.state, 'campaign_projects', ())
        assert not getattr(app.state, 'crm_matching_projects', {})
        assert not getattr(app.state, 'order_finance_projects', {})
        assert not getattr(app.state, 'unit_access_workspaces', frozenset())
    finally:
        get_settings.cache_clear()


def test_configured_bundles_serve_routes(monkeypatch):
    from fastapi.testclient import TestClient

    from buyeros_api.api.app import create_app
    from buyeros_api.settings import get_settings

    paths = (f'/v1/workspaces/{WS}/projects/{PROJECT}/email-campaigns/overview',
             f'/v1/workspaces/{WS}/projects/{PROJECT}/order-finance')

    def statuses(app):
        client = TestClient(app, raise_server_exceptions=False)
        return tuple(client.get(path).status_code for path in paths)

    monkeypatch.delenv('BUYEROS_CAMPAIGN_PROJECTS', raising=False)
    monkeypatch.delenv('BUYEROS_ORDER_FINANCE_PROJECTS', raising=False)
    get_settings.cache_clear()
    try:
        # An unmounted route is absent; a mounted route rejects the anonymous caller first.
        assert statuses(create_app()) == (404, 404)
        monkeypatch.setenv('BUYEROS_CAMPAIGN_PROJECTS', f'{WS}:{PROJECT}')
        monkeypatch.setenv('BUYEROS_ORDER_FINANCE_PROJECTS', f'{WS}:{PROJECT}:{UNIT}:{CONNECTION}')
        get_settings.cache_clear()
        assert statuses(create_app()) == (401, 401)
    finally:
        get_settings.cache_clear()


def test_startup_refuses_a_malformed_entitlement(monkeypatch):
    from buyeros_api.api.app import create_app
    from buyeros_api.settings import get_settings

    monkeypatch.setenv('BUYEROS_CAMPAIGN_PROJECTS', 'workspace-only')
    get_settings.cache_clear()
    try:
        with pytest.raises(RuntimeError, match='pilot entitlement configuration refused'):
            create_app()
    finally:
        get_settings.cache_clear()
