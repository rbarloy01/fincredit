import { forwardJson, readJson, requireManager, sendJson } from '../../../server/apiHelpers.js';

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
    if (!orgId) return sendJson(res, 403, { error: 'El manager actual no tiene organización asignada.' });
    if (typeof body.email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.email.trim()) || typeof body.name !== 'string' || !body.name.trim() || typeof body.password !== 'string' || body.password.length < 8) {
      return sendJson(res, 400, { error: 'Indica nombre, correo válido y contraseña de al menos 8 caracteres.' });
    }

    const authRes = await forwardJson(`${supabaseUrl}/auth/v1/admin/users`, {
      email: body.email.trim().toLowerCase(),
      password: body.password,
      email_confirm: true,
    }, { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` });

    if (authRes.status >= 300) return sendJson(res, 400, { error: JSON.parse(authRes.text || '{}').msg || 'Error al crear usuario' });
    const user = JSON.parse(authRes.text);
    if (!user?.id || typeof user.id !== 'string') return sendJson(res, 502, { error: 'El proveedor no confirmó el identificador de la cuenta. No se pudo completar el alta.' });

    const profileRes = await forwardJson(`${supabaseUrl}/rest/v1/profiles`, {
      id: user.id,
      name: body.name,
      email: String(body.email || '').toLowerCase(),
      role: body.role === 'manager' ? 'manager' : 'analyst',
      org_id: orgId,
    }, { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, Prefer: 'return=minimal' });

    if (profileRes.status >= 300) return sendJson(res, 502, {
      error: 'Se creó la cuenta de acceso, pero no se pudo completar su perfil. El alta requiere revisión del administrador antes de habilitar al usuario.',
      userId: user.id,
      profilePending: true,
    });

    sendJson(res, 200, { id: user.id, name: body.name, email: body.email, role: body.role === 'manager' ? 'manager' : 'analyst', createdAt: user.created_at });
  } catch (error: any) {
    sendJson(res, 500, { error: error?.message || 'Error interno' });
  }
}
