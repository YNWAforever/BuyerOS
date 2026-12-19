"""Prepare the local schema and restricted logins before starting the web service."""
import os
import re

from psycopg import sql

from .store import Store


def provision():
    admin = Store(os.environ["STUDIO_PILOT_SETUP_DSN"])
    admin.setup()
    with admin.connect() as conn:
        for role, variable in (("studio_pilot_app", "STUDIO_PILOT_DSN"),
                               ("studio_pilot_worker", "STUDIO_PILOT_WORKER_DSN")):
            params = Store(os.environ[variable])._params
            login = role + "_local"
            if (params["user"] != login or params["dbname"] != admin._params["dbname"]
                    or params["port"] != "55223" or not re.fullmatch("[a-f0-9]{64}", params["password"])):
                raise ValueError("Unexpected local service configuration")
            existing = conn.execute(
                """SELECT rolsuper, rolcreaterole, rolcreatedb, rolbypassrls, rolinherit, rolreplication
                   FROM pg_roles WHERE rolname = %s""", (login,),
            ).fetchone()
            if existing and any(existing.values()):
                raise RuntimeError("Unexpected privileged service login")
            if existing is None:
                conn.execute(sql.SQL("CREATE ROLE {} LOGIN NOINHERIT PASSWORD {} IN ROLE {}").format(
                    sql.Identifier(login), sql.Literal(params["password"]), sql.Identifier(role)))
                conn.commit()
            with Store(os.environ[variable], role=role).connect() as service:
                info = service.execute("SELECT session_user AS login, current_user AS effective").fetchone()
                if info != {"login": login, "effective": role}:
                    raise RuntimeError("Unexpected runtime role")


if __name__ == "__main__":
    provision()
