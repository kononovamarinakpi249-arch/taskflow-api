export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function json(data, status = 200) {
  return Response.json(data, {
    status,
    headers: {
      'Cache-Control': 'no-store'
    }
  });
}

export async function body(request) {
  if (!request.headers.get('Content-Type')
    ?.includes('application/json')) {
    throw new HttpError(415, 'Expected JSON');
  }

  let data;

  try {
    data = await request.json();
  } catch {
    throw new HttpError(400, 'Invalid JSON');
  }

  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new HttpError(400, 'Expected JSON object');
  }

  return data;
}

export function text(value, max, required = true) {
  if (
    typeof value !== 'string' ||
    value.length > max ||
    (required && !value.trim())
  ) {
    throw new HttpError(400, 'Invalid text');
  }

  return value.trim();
}