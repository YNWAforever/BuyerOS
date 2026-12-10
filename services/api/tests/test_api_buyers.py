from fastapi.testclient import TestClient

from buyeros_api.api.app import create_app
from buyeros_api.api.unimplemented import UNIMPLEMENTED_OPERATIONS

WORKSPACE = "11111111-1111-4111-8111-111111111111"
PROJECT = "22222222-2222-4222-8222-222222222222"
RUN = "44444444-4444-4444-8444-444444444444"


def test_buyers_list_requires_auth():
    client = TestClient(create_app(), raise_server_exceptions=False)
    response = client.get(f"/v1/workspaces/{WORKSPACE}/projects/{PROJECT}/buyers")
    assert response.status_code == 401
    assert response.json()["code"] == "UNAUTHENTICATED"


def test_unimplemented_registry_uses_declared_contract_paths():
    assert "startRun" not in UNIMPLEMENTED_OPERATIONS
    assert {"listRuns", "getRun", "cancelRun", "retryRun", "getRunEvents"}.isdisjoint(
        UNIMPLEMENTED_OPERATIONS
    )
    assert {"listDrafts", "generateDraft", "getDraft", "editDraft"}.isdisjoint(
        UNIMPLEMENTED_OPERATIONS
    )
    assert {"exportBuyers", "exportDraft", "getExport", "downloadExport"}.isdisjoint(
        UNIMPLEMENTED_OPERATIONS
    )
    for method, path in UNIMPLEMENTED_OPERATIONS.values():
        assert method in {"get", "post", "patch", "delete"}
        assert path.startswith("/v1/")


def _contract_operations() -> dict:
    import yaml
    from pathlib import Path

    spec = yaml.safe_load(Path("../../docs/buyeros/contracts/openapi.proposed.yaml").read_text(encoding="utf-8"))
    operations = {}
    for path, item in spec["paths"].items():
        for method, operation in item.items():
            if method in {"get", "post", "patch", "put", "delete"}:
                operations[operation["operationId"]] = (method, path)
    return operations


def test_unimplemented_paths_match_openapi_spec():
    paths = _contract_operations()
    for operation_id, (method, path) in UNIMPLEMENTED_OPERATIONS.items():
        assert operation_id in paths, operation_id
        assert paths[operation_id] == (method, path), operation_id


def test_registry_covers_every_unimplemented_contract_operation(monkeypatch):
    """Regression guard: an out-of-slice operation must never silently 404."""
    implemented = {
        "startOfferDocumentUpload", "getOfferDocumentUpload", "putOfferDocumentChunk",
        "completeOfferDocumentUpload", "getOfferDocumentSlides", "getOfferDocumentContentChunk",
        "getLiveness",
        "listWorkspaces",
        "listProjects",
        "createProject",
        "getProject",
        "updateProject",
        "archiveProject",
        "listICPVersions",
        "saveICPVersion",
        "approveICPVersion",
        "getReadiness",
        "getCapabilities",
        "listBuyers",
        "getBuyer",
        "listBuyerEvidence",
        "getEvidence",
        "createBuyerSnapshot",
        "updateBuyer",
        "reviewBuyers",
        "listBuyerLists", "createBuyerList", "getBuyerList", "renameBuyerList",
        "previewBuyerImport", "getBuyerImport", "confirmBuyerImport", "getBuyerImportSource",
        "changeListMemberships", "listFilterPresets", "saveFilterPreset",
        "assignBuyerOwners", "getAsyncJob", "listAsyncJobs", "retryFailedAsyncJob", "cancelAsyncJob",
        "listMemberships", "updateMembership", "getPreferences", "updatePreferences", "listAuditEvents",
        "listBudgets", "updateBudget", "startRun", "listRuns", "getRun", "cancelRun", "retryRun", "getRunEvents",
        "quoteLookup", "getLookupQuote", "cancelLookupQuote", "confirmLookup",
        "getEnrichmentJob", "cancelEnrichmentJob", "reconcileEnrichmentJob", "receiveProviderCallback",
        "listPolicyDecisions", "recordPolicyDecision", "listSuppressions", "createSuppression", "removeSuppression",
        "listPolicyControllerAuthorities", "submitPolicyActivationRequest", "listPolicyActivationRequests",
        "getPolicyActivationRequest", "decidePolicyActivationRequest", "withdrawPolicyActivationRequest",
        "uploadOfferDocument", "ingestOfferUrl", "getOfferDocument", "listOfferDocuments", "deleteOfferDocument",
        "listDrafts", "generateDraft", "getDraft", "editDraft",
        "requestDraftReview", "approveDraft", "disabledDeliveryBoundary",
        "admitDraftDelivery", "reconcileDeliveryMessage", "receiveDeliveryCallback", "listDraftDeliveryMessages",
        "exportBuyers", "exportDraft", "getExport", "downloadExport", "exportBulkFailures",
        "getUsage", "listOutcomes", "recordOutcome", "correctOutcome",
        "listEligibleAssignees", "getAsyncJobSummary", "reviewDraftGrounding",
        "previewBulkManifest", "getBulkManifest", "executeBulkManifest",
        "getWorkQueue", "listProviderOperations",
        "listResearchCandidates", "getResearchCandidateReviewContext", "reviewResearchCandidate",
        "listLeadEvidence", "listLeadReviews", "getLeadWorkflow", "getLeadCase", "prepareLeadIntent",
        "listLeadIntents", "getLeadIntent", "applyLeadIntent", "acknowledgeLeadIntent", "cancelLeadIntent",
        "listLeadPreparations", "getLeadPreparation", "listLeadPreparationRevisions",
        "getPilotBudget", "listPilotCostEvents", "searchProjectRecords",
        "createBusinessUnit", "listBusinessUnits", "listPlannedBusinessUnitGrants",
        "reviewPlannedBusinessUnitGrant", "listProjectBusinessUnitReviews", "reviewProjectBusinessUnit",
        "listCommercialAccounts", "linkCommercialProspect", "listCommercialOpportunities",
        "createCommercialOpportunity", "updateCommercialOpportunity", "listCommercialMarketPlans",
        "createCommercialMarketPlan", "updateCommercialMarketPlan", "listMarketPlanAccounts",
        "setMarketPlanAccount", "listMarketPlanQualification", "listMarketPlanEvidence",
        "listMarketPlanOutcomes", "listPlanAcceptedDeals", "proposePlanAcceptedDeal",
        "reviewPlanAcceptedDeal", "listPlanPaidTrials", "proposePlanPaidTrial", "reviewPlanPaidTrial",
    }
    monkeypatch.setenv('NEXT_PUBLIC_CONVERSATION_HOME', 'true')
    contract = _contract_operations()
    out_of_slice = set(contract) - implemented
    assert out_of_slice == set(UNIMPLEMENTED_OPERATIONS)
    # A declared implementation must have its actual contract method/path.
    runtime_paths = create_app().openapi()["paths"]
    for operation_id in implemented:
        method, path = contract[operation_id]
        assert method in runtime_paths.get(path, {}), operation_id


def test_unimplemented_declared_path_fails_closed_then_501():
    client = TestClient(create_app(), raise_server_exceptions=False)
    # Unconfigured auth: fail closed before any 501 is reachable.
    response = client.post(f"/v1/workspaces/{WORKSPACE}/projects/{PROJECT}/runs", json={})
    assert response.status_code == 401


def test_every_registry_route_is_registered_on_its_declared_path():
    """A 405 here would mean a declared path exists but its method was never registered."""
    client = TestClient(create_app(), raise_server_exceptions=False)
    for operation_id, (method, path) in UNIMPLEMENTED_OPERATIONS.items():
        concrete = path.replace("{workspace_id}", WORKSPACE).replace("{project_id}", PROJECT)
        for placeholder in ("{run_id}", "{quote_id}", "{job_id}", "{draft_id}", "{export_id}",
                            "{outcome_id}", "{buyer_id}", "{list_id}", "{evidence_id}",
                            "{suppression_id}", "{budget_id}", "{document_id}", "{provider}"):
            concrete = concrete.replace(placeholder, "44444444-4444-4444-8444-444444444444")
        response = client.request(method, concrete, json={})
        assert response.status_code == 401, (operation_id, method, concrete)


def test_list_buyers_declares_the_required_snapshot_id():
    """Auth precedes validation, so assert the contract requirement in the app's schema."""
    from buyeros_api.api.app import create_app as _create_app

    schema = _create_app().openapi()
    operation = schema["paths"]["/v1/workspaces/{workspace_id}/projects/{project_id}/buyers"]["get"]
    query = [p for p in operation["parameters"] if p["in"] == "query"]
    snapshot = [p for p in query if p["name"] == "snapshot_id"]
    assert snapshot, "snapshot_id query parameter is not declared"
    assert snapshot[0]["required"] is True


def test_no_declared_operation_is_left_on_a_501_stub(monkeypatch):
    """All contract operations now have domain routes; no stub may shadow one."""
    monkeypatch.setenv('NEXT_PUBLIC_CONVERSATION_HOME', 'true')
    app = create_app()
    assert not UNIMPLEMENTED_OPERATIONS
    contract = set(_contract_operations().values())
    registered = {(method, path) for path, methods in app.openapi()["paths"].items()
                  for method in methods if method in {"get", "post", "patch", "put", "delete"}}
    assert contract <= registered
    assert not [route for route in app.routes
                if getattr(getattr(route, "endpoint", None), "__name__", "").startswith("not_implemented_")]


def test_work_queue_reads_require_auth():
    client = TestClient(create_app(), raise_server_exceptions=False)
    for resource in ("work-queue", "provider-operations"):
        response = client.get(
            f"/v1/workspaces/{WORKSPACE}/projects/{PROJECT}/{resource}"
        )
        assert response.status_code == 401, resource
        assert response.json()["code"] == "UNAUTHENTICATED", resource
