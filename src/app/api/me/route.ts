import { body, requireUser, route } from '@/lib/http';
import { getProfile, profileInput, updateProfile } from '@/lib/services/users';

export const GET = route(async (req) => getProfile(await requireUser(req)));
export const PUT = route(async (req) => updateProfile(await requireUser(req), await body(req, profileInput)));
