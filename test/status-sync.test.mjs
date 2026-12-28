import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const base = 'http://127.0.0.1:8787/api';

async function api(path, method, data, token) {
  const response = await fetch(base + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token
        ? { Authorization: `Bearer ${token}` }
        : {})
    },
    ...(data !== undefined
      ? { body: JSON.stringify(data) }
      : {})
  });

  return {
    status: response.status,
    data: await response.json()
  };
}

async function register() {
  const result = await api('/auth/register', 'POST', {
    email: `sync-${randomUUID()}@example.test`,
    password: 'Lab-only-pass-2026!'
  });

  assert.equal(result.status, 201);
  return result.data.token;
}

test('TaskFlow status synchronization', async (t) => {
  const a = await register();
  const b = await register();

  const created = await api('/tasks', 'POST', {
    title: 'Synchronization test',
    status: 'todo',
    priority: 'medium'
  }, a);

  assert.equal(created.status, 201);
  assert.equal(created.data.status_version, 0);

  const id = created.data.id;
  const path = `/tasks/${id}/status`;

  await t.test('Status update', async () => {
    const result = await api(path, 'PATCH', {
      status: 'in_progress',
      version: 0
    }, a);

    assert.equal(result.status, 200);

    const task = await api(`/tasks/${id}`, 'GET', undefined, a);

    assert.equal(task.data.status, 'in_progress');
    assert.equal(task.data.status_version, 1);
  });

  await t.test('Repeated request', async () => {
    const result = await api(path, 'PATCH', {
      status: 'in_progress',
      version: 0
    }, a);

    assert.equal(result.status, 200);

    const task = await api(`/tasks/${id}`, 'GET', undefined, a);

    assert.equal(task.data.status_version, 1);
  });

  await t.test('Version conflict', async () => {
    const result = await api(path, 'PATCH', {
      status: 'done',
      version: 0
    }, a);

    assert.equal(result.status, 409);

    const task = await api(`/tasks/${id}`, 'GET', undefined, a);

    assert.equal(task.data.status, 'in_progress');
    assert.equal(task.data.status_version, 1);
  });

  await t.test('Foreign task', async () => {
    const result = await api(path, 'PATCH', {
      status: 'done',
      version: 1
    }, b);

    assert.equal(result.status, 404);
  });

  await t.test('Unauthorized request', async () => {
    const result = await api(path, 'PATCH', {
      status: 'done',
      version: 1
    });

    assert.equal(result.status, 401);
  });

  await t.test('Invalid version', async () => {
    const result = await api(path, 'PATCH', {
      status: 'done',
      version: -1
    }, a);

    assert.equal(result.status, 400);
  });

  await t.test('Successful retry', async () => {
    const result = await api(path, 'PATCH', {
      status: 'done',
      version: 1
    }, a);

    assert.equal(result.status, 200);

    const task = await api(`/tasks/${id}`, 'GET', undefined, a);

    assert.equal(task.data.status, 'done');
    assert.equal(task.data.status_version, 2);
  });

  await t.test('Deleted task', async () => {
    const deleted = await api(
      `/tasks/${id}`, 'DELETE', undefined, a
    );

    assert.equal(deleted.status, 200);

    const result = await api(path, 'PATCH', {
      status: 'todo',
      version: 2
    }, a);

    assert.equal(result.status, 404);
  });
});