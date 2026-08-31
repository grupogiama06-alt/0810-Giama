export type BrandKey = 'peugeot' | 'fiat'
export type ParticipantStatus = 'active' | 'inactive' | 'calling'

export interface Brand {
  id: string
  key: BrandKey
  name: string
  corporate_name: string
  primary_color: string
  logo_path: string | null
}

export interface Participant {
  id: string
  brand_id: string
  name: string
  order_position: number
  status: ParticipantStatus
  created_at: string
  updated_at: string
}

export interface RotationState {
  id: string
  brand_id: string
  current_participant_id: string | null
  covered_by_participant_id: string | null
  skip_next_participant_id: string | null
  updated_at: string
}

export interface TurnHistory {
  id: string
  brand_id: string
  participant_id: string | null
  action: string
  related_participant_id: string | null
  created_at: string
  participant?: { name: string } | null
  related_participant?: { name: string } | null
}

export interface BrandSnapshot {
  brand: Brand
  participants: Participant[]
  rotation: RotationState
  history: TurnHistory[]
}

export const BRAND_FALLBACK: Record<BrandKey, Omit<Brand, 'id'>> = {
  peugeot: {
    key: 'peugeot',
    name: 'PEUGEOT',
    corporate_name: 'PEUGEOT - ALIZZE S.A',
    primary_color: '#002454',
    logo_path: '/assets/peugeot-logo.png',
  },
  fiat: {
    key: 'fiat',
    name: 'FIAT',
    corporate_name: 'FIAT - CARGROUP S.A',
    primary_color: '#96172e',
    logo_path: '/assets/fiat-logo.png',
  },
}