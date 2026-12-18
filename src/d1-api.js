
const origins = new Set([
  'http://localhost:5173',
  'http://127.0.0.1:5173',
]);

const resources = {
  projects: ['name', 'description'],
  tasks: [
    'title',
    'description',
    'status',
    'priority',
    'projectId',
    'dueDate'
  ],
};

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function textField(value, name, max, required = false) {
  if (typeof value !== 'string') {
    throw new ApiError(400, `${name}: expected string`);
  }

  const s = value.trim();

  if ((required && !s) || s.length > max) {
    throw new ApiError(400, `${name}: invalid length`);
  }

  return s;
}

function validateDueDate(value) {
  if (value === null || value === undefined || value === '') {
    return null;
  }

  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value)
  ) {
    throw new ApiError(400, 'Invalid dueDate');
  }

  const date = new Date(`${value}T00:00:00Z`);

  if (
    Number.isNaN(date.getTime()) ||
    date.toISOString().slice(0, 10) !== value
  ) {
    throw new ApiError(400, 'Invalid dueDate');
  }

  return value;
}

async function readBody(request) {
  if (!request.headers.get('Content-Type')?.includes('application/json')) {
    throw new ApiError(415, 'Expected application/json');
  }

  let body;

  try {
    body = await request.json();
  } catch {
    throw new ApiError(400, 'Invalid JSON');
  }

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new ApiError(400, 'Expected JSON object');
  }

  return body;
}

async function validate(db, resource, input) {
  const description = textField(
    input.description ?? '',
    'description',
    2000
  );

  if (resource === 'projects') {
    return {
      name: textField(input.name, 'name', 100, true),
      description
    };
  }

  const title = textField(input.title, 'title', 150, true);
  const status = input.status ?? 'todo';
  const priority = input.priority ?? 'medium';
  const dueDate = validateDueDate(input.dueDate);

  if (!['todo', 'in_progress', 'done'].includes(status)) {
    throw new ApiError(400, 'Invalid status');
  }

  if (!['low', 'medium', 'high'].includes(priority)) {
    throw new ApiError(400, 'Invalid priority');
  }

  const projectId = input.projectId ?? null;

  if (projectId !== null) {
    if (typeof projectId !== 'string' || !projectId) {
      throw new ApiError(400, 'Invalid projectId');
    }

    const project = await db
      .prepare('SELECT id FROM projects WHERE id = ?')
      .bind(projectId)
      .first();

    if (!project) {
      throw new ApiError(400, 'Project not found');
    }
  }

  return {
    title,
    description,
    status,
    priority,
    projectId,
    dueDate
  };
}

async function crud(request, db, resource, id, json) {
  const fields = resources[resource];
  const method = request.method;

  if (method === 'GET' && !id) {
    const url = new URL(request.url);

    const status = url.searchParams.get('status');
    const search = url.searchParams.get('search');
    const limitParam = url.searchParams.get('limit');
    const offsetParam = url.searchParams.get('offset');

    const conditions = [];
    const values = [];

    if (resource === 'tasks') {
      if (status !== null) {
        if (!['todo', 'in_progress', 'done'].includes(status)) {
          throw new ApiError(400, 'Invalid status');
        }

        conditions.push('status = ?');
        values.push(status);
      }

      if (search !== null) {
        conditions.push('title LIKE ?');
        values.push(`%${search}%`);
      }
    }

    let sql = `SELECT * FROM ${resource}`;

    if (conditions.length > 0) {
      sql += ` WHERE ${conditions.join(' AND ')}`;
    }

    sql += ' ORDER BY createdAt DESC, id DESC';

    if (
      resource === 'tasks' &&
      (limitParam !== null || offsetParam !== null)
    ) {
      const limit = limitParam === null ? 50 : Number(limitParam);
      const offset = offsetParam === null ? 0 : Number(offsetParam);

      if (
        (limitParam !== null && !/^\d+$/.test(limitParam)) ||
        !Number.isInteger(limit) ||
        limit < 1 ||
        limit > 100
      ) {
        throw new ApiError(400, 'Invalid limit');
      }

      if (
        (offsetParam !== null && !/^\d+$/.test(offsetParam)) ||
        !Number.isInteger(offset) ||
        offset < 0 ||
        offset > 10000
      ) {
        throw new ApiError(400, 'Invalid offset');
      }

      sql += ' LIMIT ? OFFSET ?';
      values.push(limit, offset);
    }

    const statement = db.prepare(sql);

    const result = await (
      values.length > 0
        ? statement.bind(...values)
        : statement
    ).all();

    return json({ data: result.results });
  }

  if (method === 'GET' && id) {
    const row = await db
      .prepare(`SELECT * FROM ${resource} WHERE id = ?`)
      .bind(id)
      .first();

    if (!row) {
      throw new ApiError(404, 'Not found');
    }

    return json({ data: row });
  }

  if (method === 'POST' && !id) {
    const body = await validate(
      db,
      resource,
      await readBody(request)
    );

    const now = new Date().toISOString();
    const values = fields.map(key => body[key]);
    const columns = ['id', ...fields, 'createdAt', 'updatedAt'];
    const marks = columns.map(() => '?').join(', ');

    const row = await db.prepare(
      `INSERT INTO ${resource} (${columns.join(', ')})
       VALUES (${marks}) RETURNING *`
    )
      .bind(crypto.randomUUID(), ...values, now, now)
      .first();

    return json({ data: row }, 201);
  }

  if (method === 'PUT' && id) {
    const body = await validate(
      db,
      resource,
      await readBody(request)
    );

    const assignments = fields
      .map(key => `${key} = ?`)
      .join(', ');

    const row = await db.prepare(
      `UPDATE ${resource} SET ${assignments}, updatedAt = ?
       WHERE id = ? RETURNING *`
    )
      .bind(
        ...fields.map(key => body[key]),
        new Date().toISOString(),
        id
      )
      .first();

    if (!row) {
      throw new ApiError(404, 'Not found');
    }

    return json({ data: row });
  }

  if (method === 'DELETE' && id) {
    const result = await db
      .prepare(`DELETE FROM ${resource} WHERE id = ?`)
      .bind(id)
      .run();

    if (!result.meta.changes) {
      throw new ApiError(404, 'Not found');
    }

    return new Response(null, {
      status: 204,
      headers: json.headers
    });
  }

  throw new ApiError(405, 'Method not allowed');
}

export async function handleApi(request, env) {
  const origin = request.headers.get('Origin');

  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Vary': 'Origin',
  });

  if (origins.has(origin)) {
    headers.set('Access-Control-Allow-Origin', origin);

    headers.set(
      'Access-Control-Allow-Methods',
      'GET, POST, PUT, DELETE, OPTIONS'
    );

    headers.set(
      'Access-Control-Allow-Headers',
      'Content-Type'
    );
  }

  const json = (body, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers
    });

  json.headers = headers;

  try {
    if (origin && !origins.has(origin)) {
      throw new ApiError(403, 'Origin not allowed');
    }

    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers
      });
    }

    const path = new URL(request.url).pathname;

    if (
      path === '/api/health' &&
      request.method === 'GET'
    ) {
      await env.DB.prepare('SELECT 1 AS ok').first();

      return json({
        status: 'ok',
        database: 'connected'
      });
    }

    if (
      path === '/api/statistics' &&
      request.method === 'GET'
    ) {
      const result = await env.DB.prepare(
        `SELECT status, COUNT(*) AS count
         FROM tasks
         GROUP BY status
         ORDER BY status`
      ).all();

      return json({ data: result.results });
    }

    const match =
      /^\/api\/(projects|tasks)(?:\/([^/]+))?\/?$/.exec(path);

    if (!match) {
      throw new ApiError(404, 'Route not found');
    }

    return await crud(
      request,
      env.DB,
      match[1],
      match[2],
      json
    );

  } catch (error) {
    if (error instanceof ApiError) {
      return json(
        { error: error.message },
        error.status
      );
    }

    console.error(error);

    return json(
      { error: 'Internal server error' },
      500
    );
  }
}
