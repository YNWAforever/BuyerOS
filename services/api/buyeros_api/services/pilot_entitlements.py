"""Parse configured project entitlements for the optional pilot bundles.

Every value is an explicit, exact identifier list. A malformed entry or an
identifier that is not a UUID refuses configuration instead of granting a
bundle, so a typo cannot widen access.
"""
from uuid import UUID

def _entries(value):
    if not value:
        return ()
    return tuple(entry.strip() for entry in value.split(',') if entry.strip())

def _uuid(entry, label):
    try:
        return UUID(entry)
    except (ValueError, AttributeError, TypeError) as error:
        raise ValueError(f'{label} must be a UUID: {entry!r}') from error


def project_pairs(value):
    """Return the exact workspace and project pairs a bundle is enabled for."""
    pairs = set()
    for entry in _entries(value):
        parts = entry.split(':')
        if len(parts) != 2:
            raise ValueError(f'entitlement must be workspace:project, got {entry!r}')
        pairs.add((_uuid(parts[0], 'entitlement workspace'), _uuid(parts[1], 'entitlement project')))
    return frozenset(pairs)


def scoped_pairs(value):
    """Return exact workspace and project pairs mapped to their unit and connection."""
    pairs = {}
    for entry in _entries(value):
        parts = entry.split(':')
        if len(parts) != 4:
            raise ValueError(f'entitlement must be workspace:project:unit:connection, got {entry!r}')
        key = (_uuid(parts[0], 'entitlement workspace'), _uuid(parts[1], 'entitlement project'))
        if key in pairs:
            raise ValueError(f'duplicate entitlement for {parts[0]}:{parts[1]}')
        pairs[key] = (_uuid(parts[2], 'entitlement unit'), _uuid(parts[3], 'entitlement connection'))
    return pairs


def workspaces(value):
    """Return the exact workspaces whose project unit access is served."""
    return frozenset(_uuid(entry, 'unit access workspace') for entry in _entries(value))
