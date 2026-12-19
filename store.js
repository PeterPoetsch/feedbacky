// File-based storage: data/<projectId>/project.json + data/<projectId>/images/
// All reads and writes are synchronous, so a read-modify-write can't interleave.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const ID = /^[a-f0-9]{12}$/;

export class NotFound extends Error {
  status = 404;
}

export function createStore(root) {
  fs.mkdirSync(root, { recursive: true });

  const newId = () => crypto.randomBytes(6).toString('hex');
  const now = () => new Date().toISOString();

  const dir = (pid) => {
    if (!ID.test(pid)) throw new NotFound('Project not found');
    return path.join(root, pid);
  };
  const imageDir = (pid) => path.join(dir(pid), 'images');

  function read(pid) {
    try {
      return JSON.parse(fs.readFileSync(path.join(dir(pid), 'project.json'), 'utf8'));
    } catch (err) {
      if (err.code === 'ENOENT') throw new NotFound('Project not found');
      throw err;
    }
  }

  function write(project) {
    project.updatedAt = now();
    const file = path.join(dir(project.id), 'project.json');
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(project, null, 2));
    fs.renameSync(`${file}.tmp`, file);
    return project;
  }

  const findSession = (project, sid) => {
    const session = project.sessions.find((s) => s.id === sid);
    if (!session) throw new NotFound('Session not found');
    return session;
  };

  const findShot = (project, shotId) => {
    for (const session of project.sessions) {
      const shot = session.shots.find((s) => s.id === shotId);
      if (shot) return { session, shot };
    }
    throw new NotFound('Screenshot not found');
  };

  const removeImages = (pid, shots) => {
    for (const shot of shots) fs.rmSync(path.join(imageDir(pid), shot.file), { force: true });
  };

  return {
    newId,
    imageDir,

    list() {
      return fs
        .readdirSync(root)
        .filter((name) => ID.test(name) && fs.existsSync(path.join(root, name, 'project.json')))
        .map(read)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    },

    get: read,

    createProject(name) {
      const project = { id: newId(), name, createdAt: now(), sessions: [] };
      fs.mkdirSync(imageDir(project.id), { recursive: true });
      return write(project);
    },

    renameProject(pid, name) {
      const project = read(pid);
      project.name = name;
      return write(project);
    },

    deleteProject(pid) {
      read(pid);
      fs.rmSync(dir(pid), { recursive: true, force: true });
    },

    createSession(pid, name) {
      const project = read(pid);
      const session = { id: newId(), name, notes: '', createdAt: now(), shots: [] };
      project.sessions.unshift(session);
      write(project);
      return session;
    },

    updateSession(pid, sid, patch) {
      const project = read(pid);
      const session = findSession(project, sid);
      Object.assign(session, patch);
      write(project);
      return session;
    },

    deleteSession(pid, sid) {
      const project = read(pid);
      const session = findSession(project, sid);
      project.sessions = project.sessions.filter((s) => s !== session);
      write(project);
      removeImages(pid, session.shots);
    },

    getSession(pid, sid) {
      return findSession(read(pid), sid);
    },

    addShots(pid, sid, files) {
      const project = read(pid);
      const session = findSession(project, sid);
      const shots = files.map(({ file, name }) => ({ id: newId(), file, name, annotations: [] }));
      session.shots.push(...shots);
      write(project);
      return shots;
    },

    setAnnotations(pid, shotId, annotations) {
      const project = read(pid);
      const { shot } = findShot(project, shotId);
      shot.annotations = annotations;
      write(project);
      return shot;
    },

    getShot(pid, shotId) {
      return findShot(read(pid), shotId).shot;
    },

    deleteShot(pid, shotId) {
      const project = read(pid);
      const { session, shot } = findShot(project, shotId);
      session.shots = session.shots.filter((s) => s !== shot);
      write(project);
      removeImages(pid, [shot]);
    },
  };
}
