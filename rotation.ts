import { supabase } from './supabase'
import type { BrandKey, ParticipantStatus } from '../types'

export async function rpc<T = unknown>(name: string, args: Record<string, unknown>) {
  const { data, error } = await supabase.rpc(name, args)
  if (error) throw error
  return data as T
}

export async function bootstrapBrand(brandKey: BrandKey) {
  return rpc('bootstrap_brand', { p_brand_key: brandKey })
}

export async function setParticipantStatus(
  brandId: string,
  participantId: string,
  status: ParticipantStatus,
) {
  return rpc('set_participant_status', {
    p_brand_id: brandId,
    p_participant_id: participantId,
    p_status: status,
  })
}

export async function advanceTurn(
  brandId: string,
  actorId: string,
  adminPassword?: string,
) {
  return rpc('advance_turn', {
    p_brand_id: brandId,
    p_actor_id: actorId,
    p_admin_password: adminPassword ?? null,
  })
}

export async function startCalling(brandId: string, actorId: string) {
  return rpc('start_calling', {
    p_brand_id: brandId,
    p_actor_id: actorId,
  })
}

export async function attendedFor(brandId: string, actorId: string) {
  return rpc('attended_for', {
    p_brand_id: brandId,
    p_actor_id: actorId,
  })
}

export async function adminVerify(brandId: string, password: string) {
  return rpc<{ ok: boolean }>('admin_verify', {
    p_brand_id: brandId,
    p_password: password,
  })
}

export async function adminSaveParticipant(
  brandId: string,
  password: string,
  participantId: string | null,
  name: string,
  position: number,
) {
  return rpc('admin_save_participant', {
    p_brand_id: brandId,
    p_password: password,
    p_participant_id: participantId,
    p_name: name,
    p_order_position: position,
  })
}

export async function adminDeleteParticipant(
  brandId: string,
  password: string,
  participantId: string,
) {
  return rpc('admin_delete_participant', {
    p_brand_id: brandId,
    p_password: password,
    p_participant_id: participantId,
  })
}

export async function adminSetParticipantStatus(
  brandId: string,
  password: string,
  participantId: string,
  status: ParticipantStatus,
) {
  return rpc('admin_set_participant_status', {
    p_brand_id: brandId,
    p_password: password,
    p_participant_id: participantId,
    p_status: status,
  })
}

export async function adminSetTurn(
  brandId: string,
  password: string,
  participantId: string,
) {
  return rpc('admin_set_turn', {
    p_brand_id: brandId,
    p_password: password,
    p_participant_id: participantId,
  })
}

export async function adminReset(
  brandId: string,
  password: string,
) {
  return rpc('admin_reset_rotation', {
    p_brand_id: brandId,
    p_password: password,
  })
}

export async function adminReorder(
  brandId: string,
  password: string,
  orderedParticipantIds: string[],
) {
  return rpc('admin_reorder_participants', {
    p_brand_id: brandId,
    p_password: password,
    p_ordered_ids: orderedParticipantIds,
  })
}