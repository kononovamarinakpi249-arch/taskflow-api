
import { HttpError, json, body, text } from './http.js';

const statuses = ['todo', 'in_progress', 'done'];
const priorities = ['low', 'medium', 'high'];

const resources = {
  projects: ['name', 'description'],
  tasks: [
    'title',
    'description',
    'status',
    'priority',
    'projectId',
    'dueDate'
  ]
};

function choice(value, values) {
  if (!values.includes(value)) {
    throw new HttpError(400, 'Invalid value');
  }

  return value;
}

function validateDueDate(value) {
  if (value === null || value === undefined || value === '') {
    return null;
  }

  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value)
  ) {
    throw new HttpError(400, 'Invalid dueDate');
  }

  const date = new Date(`${value}T00:00:00Z`);

  if (
    Number.isNaN(date.getTime()) ||
    date.toISOString().slice(0, 10) !== value
  ) {
    throw new HttpError(400, 'Invalid dueDate');
  }

  return value;
}

async function validate(db, table, data, owner) {
  const description = text(
    data.description ?? '',
    2000,
    false
  );

  if (table === 'projects') {
    return {
      name: text(data.name, 100),
      description
    };
  }

  const projectId = Object.hasOwn(data, 'projectId')
    ? data.projectId
    : data.project_id ?? null;

  if (projectId !== null) {
    if (
      typeof projectId !== 'string' ||
      !projectId
    ) {
      throw new HttpError(400, 'Invalid project');
    }

    const project = await db.prepare(`
      SELECT id FROM projects
      WHERE id = ? AND owner_id = ?
    `).bind(projectId, owner).first();

    if (!project) {
      throw new HttpError(404, 'Project not found');
    }
  }

  return {
    title: text(data.title, 150),
    description,
    status: choice(data.status ?? 'todo', statuses),
    priority: choice(data.priority ?? 'medium', priorities),
    projectId,
    dueDate: validateDueDate(data.dueDate)
  };
}

export async function resourceRoute(
  request,
  db,
  path,
  owner
) {
  const method = request.method;

  if (path === '/api/statistics' && method === 'GET') {
    const result = await db.prepare(`
      SELECT status, COUNT(*) AS count
      FROM tasks
      WHERE owner_id = ?
      GROUP BY status
      ORDER BY status
    `).bind(owner).all();

    return json(result.results);
  }

  const match = path.match(
    /^\/api\/(tasks|projects)(?:\/([^/]+))?\/?$/
  );

  if (!match) {
    throw new HttpError(404, 'Not found');
  }

  const [, table, id] = match;
  const fields = resources[table];

  if (method === 'GET' && !id) {
    const url = new URL(request.url);

    const status = url.searchParams.get('status');
    const search = url.searchParams.get('search');
    const limitParam = url.searchParams.get('limit');
    const offsetParam = url.searchParams.get('offset');

    const conditions = ['owner_id = ?'];
    const values = [owner];

    if (table === 'tasks') {
      if (status !== null) {
        if (!statuses.includes(status)) {
          throw new HttpError(400, 'Invalid status');
        }

        conditions.push('status = ?');
        values.push(status);
      }

      if (search !== null) {
        conditions.push('title LIKE ?');
        values.push(`%${search}%`);
      }
    }

    let sql = `
      SELECT * FROM ${table}
      WHERE ${conditions.join(' AND ')}
      ORDER BY createdAt DESC, id DESC
    `;

    if (
      table === 'tasks' &&
      (limitParam !== null || offsetParam !== null)
    ) {
      const limit = limitParam === null
        ? 50
        : Number(limitParam);

      const offset = offsetParam === null
        ? 0
        : Number(offsetParam);

      if (
        (limitParam !== null && !/^\d+$/.test(limitParam)) ||
        !Number.isInteger(limit) ||
        limit < 1 ||
        limit > 100
      ) {
        throw new HttpError(400, 'Invalid limit');
      }

      if (
        (offsetParam !== null && !/^\d+$/.test(offsetParam)) ||
        !Number.isInteger(offset) ||
        offset < 0 ||
        offset > 10000
      ) {
        throw new HttpError(400, 'Invalid offset');
      }

      sql += ' LIMIT ? OFFSET ?';
      values.push(limit, offset);
    }

    const result = await db.prepare(sql)
      .bind(...values)
      .all();

    return json(result.results);
  }

  if (method === 'GET' && id) {
    const row = await db.prepare(`
      SELECT * FROM ${table}
      WHERE id = ? AND owner_id = ?
    `).bind(id, owner).first();

    if (!row) {
      throw new HttpError(404, 'Not found');
    }

    return json(row);
  }

  if (method === 'POST' && !id) {
    const data = await validate(
      db,
      table,
      await body(request),
      owner
    );

    const time = new Date().toISOString();

    const columns = [
      'id',
      ...fields,
      'createdAt',
      'updatedAt',
      'owner_id'
    ];

    const marks = columns.map(() => '?').join(', ');

    const row = await db.prepare(`
      INSERT INTO ${table} (${columns.join(', ')})
      VALUES (${marks})
      RETURNING *
    `).bind(
      crypto.randomUUID(),
      ...fields.map(field => data[field]),
      time,
      time,
      owner
    ).first();

    return json(row, 201);
  }

  if (method === 'PUT' && id) {
    const existing = await db.prepare(`
      SELECT id FROM ${table}
      WHERE id = ? AND owner_id = ?
    `).bind(id, owner).first();

    if (!existing) {
      throw new HttpError(404, 'Not found');
    }

    const data = await validate(
      db,
      table,
      await body(request),
      owner
    );

    const assignments = fields
      .map(field => `${field} = ?`)
      .join(', ');

    const row = await db.prepare(`
      UPDATE ${table}
      SET ${assignments}, updatedAt = ?
      WHERE id = ? AND owner_id = ?
      RETURNING *
    `).bind(
      ...fields.map(field => data[field]),
      new Date().toISOString(),
      id,
      owner
    ).first();

    if (!row) {
      throw new HttpError(404, 'Not found');
    }

    return json(row);
  }

  if (method === 'DELETE' && id) {
    if (table === 'projects') {
      const task = await db.prepare(`
        SELECT id FROM tasks
        WHERE projectId = ? AND owner_id = ?
        LIMIT 1
      `).bind(id, owner).first();

      if (task) {
        throw new HttpError(409, 'Project is not empty');
      }
    }

    const result = await db.prepare(`
      DELETE FROM ${table}
      WHERE id = ? AND owner_id = ?
    `).bind(id, owner).run();

    if (!result.meta.changes) {
      throw new HttpError(404, 'Not found');
    }

    return json({ ok: true });
  }

  throw new HttpError(405, 'Method not allowed');
}
