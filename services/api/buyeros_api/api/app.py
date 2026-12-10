import uuid
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException
from starlette.middleware.cors import CORSMiddleware

from .errors import ApiError, error_body, error_handler, http_error_handler, internal_error_handler, validation_error_handler
from .routes.audit import router as audit_router
from .routes.buyers import router as buyers_router
from .routes.budgets import router as budgets_router
from .routes.buyer_management import router as buyer_management_router
from .routes.buyer_imports import router as buyer_imports_router
from .routes.bulk_manifests import router as bulk_manifests_router
from .routes.documents import router as documents_router
from .routes.document_uploads import router as document_uploads_router
from .routes.drafts import router as drafts_router
from .routes.delivery import router as delivery_router
from .routes.delivery_history import router as delivery_history_router
from .routes.exports import router as exports_router
from .routes.enrichment import router as enrichment_router
from .routes.health import router as health_router
from .routes.release_binding import router as release_binding_router
from .routes.icp import router as icp_router
from .routes.jobs import router as jobs_router
from .routes.work_queue import router as work_queue_router
from .routes.lead_workflow import router as lead_workflow_router
from .routes.lead_preparations import router as lead_preparations_router
from .routes.pilot_budgets import router as pilot_budgets_router
from .routes.memberships import router as memberships_router
from .routes.outcomes import router as outcomes_router
from .routes.business_units import router as business_unit_router
from .routes.commercial import router as commercial_router
from .routes.projects import router as projects_router
from .routes.policy import router as policy_router
from .routes.provider_callbacks import router as provider_callbacks_router
from .routes.delivery_callbacks import router as delivery_callbacks_router
from .routes.reviews import router as reviews_router
from .routes.quotes import detail_router as quote_detail_router, router as quotes_router
from .routes.runs import detail_router as run_detail_router, router as runs_router
from .routes.settings import router as settings_router
from .routes.workspaces import router as workspaces_router
from .routes.usage import router as usage_router
from .routes.worker_internal import router as worker_internal_router
from .routes.sales_tasks import router as sales_tasks_router
from .routes.sales_outputs import router as sales_outputs_router
from .routes.xverum import router as xverum_router
from .unimplemented import router as unimplemented_router
from .write_precondition import WritePreconditionMiddleware
from buyeros_api.settings import get_settings
from buyeros_api.marketing.router import router as marketing_router


@asynccontextmanager
async def _lifespan(app: FastAPI):
    try:
        yield
    finally:
        from .deps import dispose_engines

        await dispose_engines()


def create_app() -> FastAPI:
    import os

    app = FastAPI(title="FIMMICK BuyerOS domain API", version="0.1.0", lifespan=_lifespan)
    app.add_exception_handler(ApiError, error_handler)
    app.add_exception_handler(RequestValidationError, validation_error_handler)
    app.add_exception_handler(HTTPException, http_error_handler)
    app.add_exception_handler(Exception, internal_error_handler)
    app.include_router(health_router)
    app.include_router(marketing_router)
    app.include_router(release_binding_router)
    app.include_router(settings_router)
    app.include_router(memberships_router)
    app.include_router(audit_router)
    app.include_router(workspaces_router)
    app.include_router(projects_router)
    app.include_router(budgets_router)
    app.include_router(icp_router)
    app.include_router(buyers_router)
    app.include_router(buyer_management_router)
    app.include_router(buyer_imports_router)
    app.include_router(bulk_manifests_router)
    app.include_router(documents_router)
    app.include_router(document_uploads_router)
    app.include_router(drafts_router)
    app.include_router(delivery_router)
    app.include_router(delivery_history_router)
    app.include_router(exports_router)
    app.include_router(outcomes_router)
    app.include_router(commercial_router)
    app.include_router(business_unit_router)
    app.include_router(usage_router)
    app.include_router(enrichment_router)
    app.include_router(policy_router)
    app.include_router(provider_callbacks_router)
    app.include_router(delivery_callbacks_router)
    app.include_router(jobs_router)
    app.include_router(work_queue_router)
    app.include_router(lead_workflow_router)
    app.include_router(lead_preparations_router)
    app.include_router(pilot_budgets_router)
    app.include_router(reviews_router)
    app.include_router(runs_router)
    app.include_router(run_detail_router)
    app.include_router(quotes_router)
    app.include_router(quote_detail_router)
    app.include_router(unimplemented_router)
    app.include_router(worker_internal_router)
    from .routes.sales_tasks import catalogue_router
    app.include_router(catalogue_router)
    app.include_router(sales_tasks_router)
    app.include_router(sales_outputs_router)
    app.include_router(xverum_router)
    if os.environ.get("NEXT_PUBLIC_CONVERSATION_HOME") == "true":
        from .routes.conversation import router as conversation_router
        from .routes.project_search import router as project_search_router
        app.include_router(conversation_router)
        app.include_router(project_search_router)
        from .routes.conversation_threads import router as conversation_threads_router
        app.include_router(conversation_threads_router)
        from .routes.conversation_turns import router as conversation_turns_router
        app.include_router(conversation_turns_router)
        from .routes.conversation_connections import router as conversation_connections_router
        app.include_router(conversation_connections_router)

    # This runs inside request correlation and outside route dependencies.
    app.add_middleware(WritePreconditionMiddleware)

    from ..services import pilot_entitlements
    from ..settings import get_settings as _get_settings
    _settings = _get_settings()
    try:
        if _settings.campaign_projects:
            app.state.campaign_projects = pilot_entitlements.project_pairs(_settings.campaign_projects)
        if _settings.crm_projects:
            app.state.crm_matching_projects = pilot_entitlements.scoped_pairs(_settings.crm_projects)
        if _settings.order_finance_projects:
            app.state.order_finance_projects = pilot_entitlements.scoped_pairs(_settings.order_finance_projects)
        if _settings.unit_access_workspaces:
            app.state.unit_access_workspaces = pilot_entitlements.workspaces(_settings.unit_access_workspaces)
    except ValueError as error:
        raise RuntimeError(f'pilot entitlement configuration refused: {error}') from error
    # Optional bundles serve routes only for the workspaces configured for them.
    if _settings.campaign_projects:
        from .routes.email_campaigns import router as campaign_router
        app.include_router(campaign_router)
    if _settings.crm_projects:
        from .routes.crm_matching import router as crm_router
        app.include_router(crm_router)
    if _settings.order_finance_projects:
        from .routes.order_finance import router as order_finance_router
        app.include_router(order_finance_router)

    @app.middleware("http")
    async def request_id_middleware(request: Request, call_next):
        from ..services.audit_service import request_correlation
        from ..services.project_access import unit_access_fixture

        supplied = request.headers.get("X-Request-ID")
        try:
            request.state.request_id = str(uuid.UUID(supplied)) if supplied else str(uuid.uuid4())
        except ValueError:
            request.state.request_id = str(uuid.uuid4())
        from ..services.api_rate_limit import classify_request, request_rate_bucket
        marker = request_correlation.set(request.state.request_id)
        bucket_marker = request_rate_bucket.set(classify_request(request.method, request.url.path))
        fixture_workspace = getattr(request.app.state, 'unit_scope_fixture_workspace', None)
        if fixture_workspace is None:
            # Configured pilot workspaces serve project unit access; nothing else does.
            parts = request.url.path.split('/')
            if len(parts) > 3 and parts[1] == 'v1' and parts[2] == 'workspaces':
                configured = getattr(request.app.state, 'unit_access_workspaces', frozenset())
                try:
                    fixture_workspace = uuid.UUID(parts[3]) if uuid.UUID(parts[3]) in configured else None
                except ValueError:
                    fixture_workspace = None
        unit_marker = unit_access_fixture.set(fixture_workspace)
        sales_path = '/sales-tasks' in request.url.path or '/sales-outputs' in request.url.path or '/xverum/' in request.url.path or '/conversation-turns' in request.url.path
        try:
            from ..services.conversation_access import sales_enabled
            parts = request.url.path.split('/')
            sales_admission = request.method == 'POST' and request.url.path.rstrip('/').endswith('/sales-tasks')
            if sales_admission and (len(parts) < 4 or not sales_enabled(parts[3])):
                response = JSONResponse(status_code=404,
                    content=error_body(request, code="NOT_FOUND", message="request failed"))
            elif (("/conversation-threads" in request.url.path or "/conversation-connections" in request.url.path
                   or "/conversation-turns" in request.url.path)
                    and os.environ.get("NEXT_PUBLIC_CONVERSATION_HOME") != "true"):
                response = JSONResponse(status_code=404,
                    content=error_body(request, code="NOT_FOUND", message="request failed"))
            elif (request.method == "GET" and request.url.path.startswith("/v1/")
                    and not get_settings().live_read_enabled):
                response = JSONResponse(
                    status_code=503,
                    content=error_body(request, code="READ_DISABLED",
                                       message="live reads are temporarily disabled",
                                       retryable=True),
                )
            else:
                response = await call_next(request)
        except Exception as exc:
            if not sales_path:
                raise
            response = await internal_error_handler(request, exc)
        finally:
            unit_access_fixture.reset(unit_marker)
            request_rate_bucket.reset(bucket_marker)
            request_correlation.reset(marker)
        if fixture_workspace is not None and request.url.path.startswith(f'/v1/workspaces/{fixture_workspace}/'):
            response.headers['Cache-Control'] = 'private, no-store'
        elif sales_path or "/conversation-threads" in request.url.path or "/conversation-connections" in request.url.path or "/conversation-turns" in request.url.path:
            response.headers["Cache-Control"] = "no-store"
        response.headers["X-Request-ID"] = request.state.request_id
        return response

    app.add_middleware(
        CORSMiddleware,
        allow_origins=get_settings().cors_origins,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type", "Idempotency-Key", "If-Match", "X-BuyerOS-If-Match", "X-Request-ID", "Last-Event-ID", "X-Chunk-Sha256"],
        expose_headers=["X-Request-ID", "ETag"],
        allow_credentials=False,
        max_age=600,
    )
    return app


app = create_app()
