# Bridge to Hermes' "holographic" memory provider (plugins/holographic/store.py).
# Run by server/hermes-memory.js with Hermes' bundled interpreter:  python -I hermes-memory.py <hermes_home>
# JSON request on stdin, ONE JSON reply line on stdout prefixed "@@HM@@". Writes go through MemoryStore's own
# methods (FTS, entity links and HRR vectors stay consistent); nothing here touches the SQLite file directly.
# Fact text is never written to stderr/logs.
import json
import os
import re
import sys

for _k in ('PYTHONHOME', 'PYTHONPATH', 'VIRTUAL_ENV'):
    os.environ.pop(_k, None)

MARK = '@@HM@@'
SLUG = re.compile(r'^[a-z0-9][a-z0-9_-]{0,31}$')
MAX_FACT = 2000
MAX_LIST = 500


def out(obj):
    sys.stdout.write('\n' + MARK + json.dumps(obj, ensure_ascii=True) + '\n')
    sys.stdout.flush()


def fail(code):
    out({'ok': False, 'error': code})
    sys.exit(0)


def row(f):
    return {
        'id': int(f['fact_id']),
        'content': f.get('content', ''),
        'category': f.get('category') or 'general',
        'trust': round(float(f.get('trust_score', 0.5)), 2),
        'updated_at': f.get('updated_at') or f.get('created_at'),
    }


def main():
    if len(sys.argv) < 2:
        fail('bad_args')
    home = sys.argv[1]
    try:
        req = json.loads(sys.stdin.read(65536))
    except Exception:
        fail('bad_json')
    if not isinstance(req, dict):
        fail('bad_json')
    op = req.get('op')
    if op not in ('list', 'create', 'update', 'delete'):
        fail('bad_op')
    content = req.get('content')
    category = req.get('category')
    if content is not None and (not isinstance(content, str) or not content.strip() or len(content) > MAX_FACT):
        fail('bad_content')
    if category is not None and (not isinstance(category, str) or not SLUG.match(category)):
        fail('bad_category')
    fid = req.get('id')
    if op in ('update', 'delete') and (not isinstance(fid, int) or isinstance(fid, bool) or fid < 1):
        fail('bad_id')
    if op == 'create' and content is None:
        fail('bad_content')
    if op == 'update' and content is None and category is None:
        fail('bad_content')

    sys.path.insert(0, os.path.join(home, 'hermes-agent'))
    sys._hermes_pin_default_home = True
    os.environ['HERMES_HOME'] = home
    try:
        import hermes_bootstrap  # noqa: F401 - puts Hermes' site-packages on the path
        sys.path.insert(0, os.path.join(home, 'plugins'))
        from holographic.store import MemoryStore, DuplicateContentError
        from holographic.retrieval import FactRetriever
    except Exception:
        fail('import_failed')
    try:
        # Same DB the gateway uses: plugins.hermes-memory-store.db_path (under AGENT_HOME when set).
        agent_db = os.path.join(os.environ['AGENT_HOME'], 'memory', 'holographic', 'memory_store.db') if os.environ.get('AGENT_HOME') else None
        db_path = os.environ.get('HERMES_MEMORY_DB') or (agent_db if agent_db and os.path.isfile(agent_db) else os.path.join(home, 'memory_store.db'))
        store = MemoryStore(db_path=db_path)
    except Exception:
        fail('open_failed')
    try:
        if op == 'list':
            limit = max(1, min(int(req.get('limit') or MAX_LIST), MAX_LIST))
            q = (req.get('query') or '').strip()[:200]
            if q:
                facts = FactRetriever(store=store).search(q, category=category, min_trust=0.0, limit=limit)
            else:
                facts = store.list_facts(category=category, min_trust=0.0, limit=MAX_LIST)
                facts.sort(key=lambda f: f.get('updated_at') or '', reverse=True)
                facts = facts[:limit]
            cats = sorted({(r[0] or 'general') for r in store.read('SELECT DISTINCT category FROM facts')})
            out({'ok': True, 'facts': [row(f) for f in facts], 'total': store.count_facts(), 'categories': cats})
        elif op == 'create':
            new_id, created = store.add_fact_status(content, category=category or 'general')
            out({'ok': True, 'id': int(new_id)} if created else {'ok': False, 'error': 'duplicate'})
        elif op == 'update':
            try:
                found = store.update_fact(fid, content=content, category=category)
            except DuplicateContentError:
                fail('duplicate')
            out({'ok': True} if found else {'ok': False, 'error': 'not_found'})
        else:
            out({'ok': True} if store.remove_fact(fid) else {'ok': False, 'error': 'not_found'})
    except SystemExit:
        raise
    except Exception as e:
        out({'ok': False, 'error': 'failed', 'kind': type(e).__name__})
    finally:
        try:
            store.close()
        except Exception:
            pass


main()
