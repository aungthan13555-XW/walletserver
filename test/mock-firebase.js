 'use strict';

// Minimal Firebase Realtime Database mock for QR-login unit/integration tests.
function deepClone(v) {
  return v == null ? v : JSON.parse(JSON.stringify(v));
}

function getPath(root, path) {
  if (!path) return root;
  const parts = String(path).split('/').filter(Boolean);
  let cur = root;
  for (const p of parts) {
    if (cur == null || typeof cur !== 'object') return null;
    cur = cur[p];
  }
  return cur === undefined ? null : cur;
}

function setPath(root, path, value) {
  const parts = String(path).split('/').filter(Boolean);
  if (!parts.length) return;
  let cur = root;
  for (let i = 0; i < parts.length - 1; i++) {
    const p = parts[i];
    if (cur[p] == null || typeof cur[p] !== 'object') cur[p] = {};
    cur = cur[p];
  }
  const last = parts[parts.length - 1];
  if (value === null) delete cur[last];
  else cur[last] = deepClone(value);
}

function updatePath(root, path, patch) {
  const parts = String(path).split('/').filter(Boolean);
  let cur = root;
  for (const p of parts) {
    if (cur[p] == null || typeof cur[p] !== 'object') cur[p] = {};
    cur = cur[p];
  }
  for (const [k, v] of Object.entries(patch || {})) {
    const segs = String(k).split('/').filter(Boolean);
    if (segs.length === 1) {
      if (v === null) delete cur[segs[0]];
      else cur[segs[0]] = deepClone(v);
    } else {
      let nested = cur;
      for (let i = 0; i < segs.length - 1; i++) {
        if (nested[segs[i]] == null || typeof nested[segs[i]] !== 'object') nested[segs[i]] = {};
        nested = nested[segs[i]];
      }
      const last = segs[segs.length - 1];
      if (v === null) delete nested[last];
      else nested[last] = deepClone(v);
    }
  }
}

function createMockDb(initial) {
  const root = deepClone(initial || {});
  function ref(path) {
    const full = String(path || '');
    return {
      path: full,
      child(sub) { return ref(full.replace(/\/+$/, '') + '/' + String(sub).replace(/^\/+/, '')); },
      async once(event) {
        if (event !== 'value') throw new Error('only value supported');
        const val = getPath(root, full);
        return {
          exists: () => val != null,
          val: () => deepClone(val)
        };
      },
      async set(value) {
        setPath(root, full, value);
      },
      async update(patch) {
        updatePath(root, full, patch);
      },
      async remove() {
        setPath(root, full, null);
      },
      async transaction(updateFn, onComplete, applyLocally) {
        // Simulate server-authoritative transaction: always use current value.
        let current = deepClone(getPath(root, full));
        const result = updateFn(current);
        if (result === undefined) {
          const snapVal = deepClone(getPath(root, full));
          return { committed: false, snapshot: { val: () => snapVal } };
        }
        setPath(root, full, result);
        const snapVal = deepClone(getPath(root, full));
        return { committed: true, snapshot: { val: () => snapVal } };
      }
    };
  }
  return {
    ref,
    _root: root,
    dump() { return deepClone(root); }
  };
}

module.exports = { createMockDb };
