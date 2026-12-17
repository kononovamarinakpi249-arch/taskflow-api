CREATE TABLE projects (
 id TEXT PRIMARY KEY NOT NULL,
 name TEXT NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 100),
 description TEXT NOT NULL DEFAULT '',
 createdAt TEXT NOT NULL,
 updatedAt TEXT NOT NULL
);

CREATE TABLE tasks (
 id TEXT PRIMARY KEY NOT NULL,
 title TEXT NOT NULL CHECK(length(trim(title)) BETWEEN 1 AND 150),
 description TEXT NOT NULL DEFAULT '',
 status TEXT NOT NULL DEFAULT 'todo'
   CHECK(status IN ('todo', 'in_progress', 'done')),
 priority TEXT NOT NULL DEFAULT 'medium'
   CHECK(priority IN ('low', 'medium', 'high')),
 projectId TEXT REFERENCES projects(id) ON DELETE SET NULL,
 createdAt TEXT NOT NULL,
 updatedAt TEXT NOT NULL
);

CREATE INDEX idx_tasks_project ON tasks(projectId);
CREATE INDEX idx_tasks_status ON tasks(status);