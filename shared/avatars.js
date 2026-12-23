// The characters players can sit at the table as. Each id maps to public/models/avatars/<id>.glb.
// All of them share one humanoid skeleton (Hips/Abdomen/Torso/Neck/Head, UpperArm/LowerArm/Fist
// per side), so the same procedural animation drives every one of them.
export const AVATARS = [
  { id: 'suit', name: 'The Suit' },
  { id: 'casual', name: 'The Regular' },
  { id: 'knight', name: 'The Knight' },
  { id: 'ninja', name: 'The Ninja' },
  { id: 'soldier', name: 'The Soldier' },
  { id: 'zombie', name: 'The Zombie' },
  { id: 'cow', name: 'The Cow' },
];

// Accepts an avatar id, or a legacy numeric avatar, and always returns a valid id.
export function avatarId(a) {
  if (typeof a === 'string' && AVATARS.some((x) => x.id === a)) return a;
  const n = Math.abs(Math.floor(Number(a))) || 0;
  return AVATARS[n % AVATARS.length].id;
}
