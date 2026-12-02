import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { db, userGroups } from './db.js';
import { config } from './config.js';

const COOKIE = 'mf_session';

export function publicUser(u) {
  return { id: u.id, username: u.username, name: u.name, email: u.email, groups: userGroups(u), active: !!u.active };
}

export function login(req, res) {
  const { username, password } = req.body || {};
  const u = db.prepare('SELECT * FROM users WHERE username = ? AND active = 1').get(String(username || '').trim().toLowerCase());
  if (!u || !bcrypt.compareSync(String(password || ''), u.password_hash)) {
    return res.status(401).json({ error: 'Wrong username or password' });
  }
  const token = jwt.sign({ uid: u.id }, config.jwtSecret, { expiresIn: `${config.sessionHours}h` });
  res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'lax', secure: process.env.COOKIE_SECURE === 'true', maxAge: config.sessionHours * 3600e3 });
  res.json(publicUser(u));
}

export function logout(req, res) {
  res.clearCookie(COOKIE);
  res.json({ ok: true });
}

export function requireAuth(req, res, next) {
  try {
    const { uid } = jwt.verify(req.cookies?.[COOKIE] || '', config.jwtSecret);
    const u = db.prepare('SELECT * FROM users WHERE id = ? AND active = 1').get(uid);
    if (!u) throw new Error('inactive');
    req.user = publicUser(u);
    next();
  } catch {
    res.status(401).json({ error: 'Not signed in' });
  }
}

export const hasGroup = (user, ...groups) => groups.some((g) => user.groups.includes(g));

export function requireGroup(...groups) {
  return (req, res, next) => (hasGroup(req.user, ...groups) ? next() : res.status(403).json({ error: 'Not allowed' }));
}
