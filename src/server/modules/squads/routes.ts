import type { Express } from 'express';
import type { RouteDependencies } from '../../http/route-dependencies.ts';


export function registerSquadsRoutes(app: Express, deps: Pick<RouteDependencies, 'db'>) {
  const { db } = deps;
// SQUADS
app.get('/api/squads', (_req, res) => res.json({ squads: db.prepare(`SELECT s.*,u.display_name owner_name,(SELECT COUNT(*) FROM squad_members WHERE squad_id=s.id) members FROM squads s JOIN users u ON u.id=s.owner_id ORDER BY s.created_at DESC`).all() }));
}
