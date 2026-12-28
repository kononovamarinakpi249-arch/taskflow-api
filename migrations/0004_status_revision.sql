ALTER TABLE tasks ADD COLUMN status_version INTEGER NOT NULL DEFAULT 0;

CREATE TRIGGER tasks_status_changed
AFTER UPDATE OF status ON tasks
WHEN NEW.status <> OLD.status
BEGIN
    UPDATE tasks
    SET status_version = OLD.status_version + 1
    WHERE id = NEW.id;
END;
