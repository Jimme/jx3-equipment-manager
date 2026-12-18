from datetime import datetime, timedelta, timezone
from sqlalchemy import delete, select


def prune_previews(session, model):
    now = datetime.now(timezone.utc)
    for applied, lifetime in ((False, timedelta(minutes=30)), (True, timedelta(days=7))):
        condition = model.result_json.is_not(None) if applied else model.result_json.is_(None)
        expired = select(model.id).where(condition, model.created_at < (now - lifetime).isoformat()).limit(100)
        session.execute(delete(model).where(model.id.in_(expired)).execution_options(synchronize_session=False))
