import { readJson, requireManager, sendJson } from '../../../server/apiHelpers.js';

export default async function handler(req: any, res: any) {
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed' });
  try {
    const body = await readJson(req);
    const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
    const serviceKey = process.env.SUPABASE_SERVICE_KEY;
    if (!supabaseUrl || !serviceKey) return sendJson(res, 500, { error: 'Supabase admin env missing' });
    const access = await requireManager(req, supabaseUrl, serviceKey);
    if (!access.ok) return sendJson(res, access.status, { error: access.error });

    const orgId = access.profile?.org_id;
    if (!orgId) return sendJson(res, 403, { error: 'El manager no tiene organización asignada.' });
    const userId = body?.userId;
    if (typeof userId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(userId)) {
      return sendJson(res, 400, { error: 'Identificador de usuario inválido.' });
    }
    if (userId.toLowerCase() === String(access.user.id).toLowerCase()) return sendJson(res, 403, { error: 'No puedes eliminar tu propia cuenta.' });
    // La clave administrativa omite RLS: verificar la organización antes de eliminar en Auth.
    const targetResponse = await fetch(`${supabaseUrl}/rest/v1/profiles?select=id,org_id&id=eq.${encodeURIComponent(userId)}&org_id=eq.${encodeURIComponent(orgId)}&limit=1`, {
      headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` },
    });
    if (!targetResponse.ok) return sendJson(res, 502, { error: 'No se pudo verificar la organización del usuario.' });
    const targets = await targetResponse.json();
    if (!Array.isArray(targets) || targets.length !== 1 || targets[0].org_id !== orgId || String(targets[0].id).toLowerCase() !== userId.toLowerCase()) {
      return sendJson(res, 404, { error: 'Usuario no encontrado en tu organización.' });
    }

    const response = await fetch(`${supabaseUrl}/auth/v1/admin/users/${encodeURIComponent(userId)}`, {
      method: 'DELETE',
      headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` },
    });
    const text = await response.text();
    res.status(response.status < 300 ? 200 : response.status).setHeader('Content-Type', 'application/json');
    res.end(response.status < 300 ? '{}' : text);
  } catch (error: any) {
    sendJson(res, 500, { error: error?.message || 'Error interno' });
  }
}
