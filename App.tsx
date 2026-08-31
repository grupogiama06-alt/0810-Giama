import { useEffect, useMemo, useState } from 'react'
import { ArrowLeft, ArrowRight, ArrowUp, ArrowDown, Check, ChevronRight, History, LogOut, Settings, UserRound, PhoneCall, UserCheck, X, RefreshCcw } from 'lucide-react'
import { supabase, supabaseConfigured } from './lib/supabase'
import { adminDeleteParticipant, adminReorder, adminReset, adminSaveParticipant, adminSetParticipantStatus, adminSetTurn, adminVerify, advanceTurn, attendedFor, bootstrapBrand, setParticipantStatus, startCalling } from './lib/rotation'
import type { Brand, BrandKey, Participant, ParticipantStatus, RotationState, TurnHistory } from './types'
import { BRAND_FALLBACK } from './types'

type Screen = 'brand' | 'identity' | 'panel' | 'admin'
type Notice = { type: 'ok' | 'error'; text: string }

const sessionKey = 'rotacion0810.identity'

function App() {
  const [screen, setScreen] = useState<Screen>('brand')
  const [brandKey, setBrandKey] = useState<BrandKey | null>(null)
  const [brand, setBrand] = useState<Brand | null>(null)
  const [participants, setParticipants] = useState<Participant[]>([])
  const [rotation, setRotation] = useState<RotationState | null>(null)
  const [history, setHistory] = useState<TurnHistory[]>([])
  const [identity, setIdentity] = useState<Participant | null>(null)
  const [adminPassword, setAdminPassword] = useState('')
  const [notice, setNotice] = useState<Notice | null>(null)
  const [loading, setLoading] = useState(false)
  const [online, setOnline] = useState(true)
  const [adminUnlocked, setAdminUnlocked] = useState(false)

  function showNotice(text: string, type: Notice['type'] = 'ok') {
    setNotice({ text, type })
    window.setTimeout(() => setNotice(null), 3500)
  }

  async function loadBrand(key: BrandKey) {
    setLoading(true)
    setBrandKey(key)
    try {
      const data = await bootstrapBrand(key)
      setBrand(data.brand)
      setParticipants(data.participants ?? [])
      setRotation(data.rotation)
      setHistory(data.history ?? [])
      const saved = sessionStorage.getItem(`${sessionKey}.${key}`)
      if (saved) {
        const savedParticipant = (data.participants ?? []).find((p: Participant) => p.id === saved)
        if (savedParticipant) setIdentity(savedParticipant)
      }
      setScreen((data.participants ?? []).length ? 'identity' : 'admin')
      if (!(data.participants ?? []).length) {
        showNotice(`Configurá tu equipo ${key.toUpperCase()} para comenzar.`, 'ok')
      }
    } catch (e: any) {
      showNotice(e?.message || 'No se pudo conectar con Supabase.', 'error')
      setBrand({
        id: key,
        ...BRAND_FALLBACK[key],
      } as Brand)
      setParticipants([])
      setRotation(null)
      setHistory([])
      setScreen('identity')
    } finally {
      setLoading(false)
    }
  }

  function changeBrand() {
    setBrandKey(null); setBrand(null); setIdentity(null); setAdminUnlocked(false)
    setAdminPassword(''); setParticipants([]); setRotation(null); setHistory([])
    setScreen('brand')
  }

  async function refreshBrand() {
    if (!brandKey) return
    try {
      const data = await bootstrapBrand(brandKey)
      setBrand(data.brand); setParticipants(data.participants ?? []); setRotation(data.rotation); setHistory(data.history ?? [])
      if (identity) {
        const fresh = (data.participants ?? []).find((p: Participant) => p.id === identity.id)
        if (fresh) setIdentity(fresh)
      }
    } catch (e: any) {
      showNotice(e?.message || 'Error actualizando.', 'error')
    }
  }

  useEffect(() => {
    if (!brandKey || !supabaseConfigured) return
    const channel = supabase.channel(`rotation-${brandKey}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'participants' }, refreshBrand)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'rotation_state' }, refreshBrand)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'turn_history' }, refreshBrand)
      .subscribe((status) => setOnline(status === 'SUBSCRIBED'))
    return () => { supabase.removeChannel(channel) }
  }, [brandKey, identity?.id])

  const current = useMemo(
    () => participants.find(p => p.id === rotation?.current_participant_id) ?? null,
    [participants, rotation],
  )
  const coveredBy = useMemo(
    () => participants.find(p => p.id === rotation?.covered_by_participant_id) ?? null,
    [participants, rotation],
  )
  const nextPreview = useMemo(() => {
    if (!current || participants.length === 0) return null
    const active = participants.filter(p => p.status !== 'inactive' && p.status !== 'calling')
    if (!active.length) return null
    const ordered = [...participants].sort((a,b) => a.order_position - b.order_position)
    const index = ordered.findIndex(p => p.id === current.id)
    const skip = rotation?.skip_next_participant_id
    for (let i=1; i<=ordered.length; i++) {
      const candidate = ordered[(index+i) % ordered.length]
      if (candidate.id !== skip && candidate.status === 'active') return candidate
    }
    return active.find(p => p.id !== current.id) ?? current
  }, [current, participants, rotation])

  async function chooseIdentity(p: Participant) {
    setIdentity(p)
    sessionStorage.setItem(`${sessionKey}.${brandKey}`, p.id)
    setScreen('panel')
  }

  async function runAction(fn: () => Promise<unknown>, success = 'Cambio guardado y sincronizado con el equipo.') {
    setLoading(true)
    try { await fn(); await refreshBrand(); showNotice(success) }
    catch (e: any) { showNotice(e?.message || 'La operación no pudo completarse.', 'error') }
    finally { setLoading(false) }
  }

  async function nextTurn() {
    if (!brand || !identity) return
    await runAction(() => advanceTurn(brand.id, identity.id), 'Siguiente turno asignado.')
  }
  async function callOut() {
    if (!brand || !identity) return
    await runAction(() => startCalling(brand.id, identity.id), 'Se registró EN LLAMADA y se asignó el siguiente participante.')
  }
  async function attended() {
    if (!brand || !identity) return
    await runAction(() => attendedFor(brand.id, identity.id), 'Se registró ATENDÍ POR y el turno volvió al participante cubierto.')
  }
  async function status(status: ParticipantStatus) {
    if (!brand || !identity) return
    await runAction(() => setParticipantStatus(brand.id, identity.id, status), `Estado cambiado a ${statusLabel(status)}.`)
  }

  async function enterAdmin() {
    if (!brand) return
    if (!adminPassword) { showNotice('Ingresá la contraseña de administrador.', 'error'); return }
    setLoading(true)
    try {
      const result = await adminVerify(brand.id, adminPassword)
      if (!result?.ok) throw new Error('CONTRASEÑA INCORRECTA')
      setAdminUnlocked(true); setScreen('admin'); showNotice('Acceso administrativo habilitado.')
    } catch (e: any) {
      showNotice(e?.message || 'CONTRASEÑA INCORRECTA', 'error')
    } finally { setLoading(false) }
  }

  if (screen === 'brand') return <BrandSelection onSelect={loadBrand} loading={loading} />
  if (!brand) return <div className="min-h-screen grid place-items-center">Cargando…</div>
  if (screen === 'identity') return <IdentitySelection brand={brand} participants={participants} onChoose={chooseIdentity} onChangeBrand={changeBrand} onAdmin={() => setScreen('admin')} loading={loading} />
  if (screen === 'admin') return <AdminPanel
    brand={brand} participants={participants} rotation={rotation} history={history}
    password={adminPassword} setPassword={setAdminPassword} unlocked={adminUnlocked}
    onUnlock={enterAdmin} onExit={() => { setAdminUnlocked(false); setAdminPassword(''); setScreen(participants.length ? (identity ? 'panel' : 'identity') : 'identity') }}
    onRefresh={refreshBrand} onNotice={showNotice} loading={loading}
  />
  return <MainPanel
    brand={brand} participants={participants} rotation={rotation} current={current} coveredBy={coveredBy}
    nextPreview={nextPreview} identity={identity} history={history} online={online}
    onNext={nextTurn} onCall={callOut} onAttended={attended} onStatus={status}
    onAdmin={() => setScreen('admin')} onChangeBrand={changeBrand} loading={loading}
  />
}

function BrandSelection({ onSelect, loading }: { onSelect: (key: BrandKey) => void; loading: boolean }) {
  return <div className="min-h-screen bg-[#f5f5f3] relative overflow-hidden">
    <div className="absolute right-[-8%] top-[-5%] text-[22rem] leading-none font-display font-black text-black/[0.025] select-none">0810</div>
    <div className="max-w-[1320px] mx-auto min-h-screen px-8 py-16 flex flex-col justify-between">
      <div>
        <div className="flex items-center gap-3 text-xs tracking-[.28em] uppercase"><span className="w-8 h-[2px] bg-black"/><span>Sistema interno 0810</span></div>
        <h1 className="font-display font-black uppercase text-[clamp(4.5rem,8vw,8.8rem)] leading-[.78] tracking-[-.05em] mt-6 max-w-[620px]">¿Qué marca<br/>querés<br/>ingresar?</h1>
        <p className="mt-8 text-sm text-black/55 max-w-[520px]">Elegí el equipo de trabajo. Cada rueda funciona de forma completamente independiente.</p>
      </div>
      <div className="grid md:grid-cols-2 gap-3 max-w-[920px] mt-12">
        <BrandCard keyName="peugeot" title="PEUGEOT" corporate="ALIZZE S.A" color="#002454" onClick={() => onSelect('peugeot')} loading={loading}/>
        <BrandCard keyName="fiat" title="FIAT" corporate="CARGROUP S.A" color="#96172e" onClick={() => onSelect('fiat')} loading={loading}/>
      </div>
      {!supabaseConfigured && <div className="mt-5 max-w-[920px] border border-amber-300 bg-amber-50 p-4 text-[11px] text-amber-900">
        <strong>Configuración pendiente:</strong> completá <code>VITE_SUPABASE_URL</code> y <code>VITE_SUPABASE_ANON_KEY</code> en <code>.env</code> para conectar la rueda a Supabase. La interfaz ya está preparada.
      </div>}
      <div className="pt-12 text-[10px] tracking-[.22em] uppercase text-black/35">Rotación en vivo · Dos marcas · Una sola herramienta</div>
    </div>
  </div>
}

function BrandCard({ keyName, title, corporate, color, onClick, loading }: any) {
  const logo = keyName === 'peugeot' ? '/assets/peugeot-logo.png' : '/assets/fiat-logo.png'
  return <button disabled={loading} onClick={onClick} className="group text-left bg-[#090909] text-white min-h-[155px] p-7 relative overflow-hidden border-b-[6px] transition-transform hover:-translate-y-1" style={{borderBottomColor: color}}>
    <div className="flex items-center gap-6 h-full">
      <div className="w-[92px] h-[92px] bg-white grid place-items-center shrink-0 p-3"><img src={logo} alt={title} className="max-w-full max-h-full object-contain"/></div>
      <div>
        <div className="text-[9px] tracking-[.2em] uppercase text-white/45">Ingresar a</div>
        <div className="font-display font-black text-5xl leading-none mt-1">{title}</div>
        <div className="text-[10px] tracking-[.18em] uppercase text-white/45 mt-2">{corporate}</div>
      </div>
      <ArrowRight className="ml-auto group-hover:translate-x-2 transition-transform" size={22}/>
    </div>
  </button>
}

function Header({ brand, onAdmin, onChangeBrand, online }: { brand: Brand; onAdmin: () => void; onChangeBrand: () => void; online?: boolean }) {
  return <header className="h-[62px] bg-[#090909] text-white border-b-2 flex items-center" style={{borderBottomColor: brand.primary_color}}>
    <div className="w-full max-w-[1110px] mx-auto px-5 flex items-center gap-4">
      <div className="w-11 h-11 bg-white p-1.5 grid place-items-center"><img src={brand.logo_path || ''} alt={brand.name} className="max-w-full max-h-full object-contain"/></div>
      <div className="leading-none">
        <div className="text-[8px] tracking-[.2em] text-white/45 uppercase">0810 · Rotación</div>
        <div className="font-display font-bold text-[15px] mt-1">{brand.corporate_name}</div>
      </div>
      <div className="ml-auto flex items-center gap-3">
        <span className="hidden sm:flex items-center gap-2 text-[9px] tracking-[.15em] uppercase text-white/65"><span className={`w-2 h-2 rounded-full ${online ? 'bg-emerald-400' : 'bg-red-400'}`}/>{online ? 'Sistema en línea' : 'Sincronización pendiente'}</span>
        <button onClick={onChangeBrand} className="border border-white/20 px-3 py-2 text-[9px] uppercase tracking-[.08em] hover:bg-white/10"><ArrowLeft size={13} className="inline mr-1"/> Cambiar marca</button>
        <button onClick={onAdmin} className="px-4 py-2 text-[9px] uppercase tracking-[.08em] font-bold" style={{backgroundColor: brand.primary_color}}><Settings size={13} className="inline mr-1"/> Administrar</button>
      </div>
    </div>
  </header>
}

function IdentitySelection({ brand, participants, onChoose, onChangeBrand, onAdmin, loading }: any) {
  const active = participants.filter((p: Participant) => p.status !== 'inactive')
  return <div className="min-h-screen bg-[#f3f4f2]">
    <Header brand={brand} online onAdmin={onAdmin} onChangeBrand={onChangeBrand}/>
    <main className="max-w-[1110px] mx-auto px-5 py-16">
      <div className="text-[10px] tracking-[.22em] uppercase flex items-center gap-2" style={{color: brand.primary_color}}><span className="w-7 h-[2px]" style={{backgroundColor: brand.primary_color}}/> Acceso al equipo</div>
      <h1 className="font-display font-black uppercase text-7xl leading-[.82] mt-4">¿Quién<br/>sos?</h1>
      <p className="mt-5 text-sm text-black/50">Seleccioná tu nombre para entrar a la rueda. No se requiere contraseña.</p>
      {participants.length === 0 ? <div className="mt-10 bg-white border p-8 max-w-[700px]"><div className="font-display font-black text-3xl uppercase">Configurá tu equipo {brand.name}</div><p className="text-sm text-black/55 mt-2">Agregá los integrantes que participarán de la rotación 0810 desde Administración.</p><button onClick={onAdmin} className="mt-6 px-5 py-3 text-white text-xs font-bold uppercase" style={{backgroundColor: brand.primary_color}}>Ir al panel administrador</button></div> :
      <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3 mt-10 max-w-[930px]">
        {participants.map((p: Participant) => <button key={p.id} disabled={p.status === 'inactive' || loading} onClick={() => onChoose(p)} className="bg-white border p-5 text-left flex items-center gap-4 hover:-translate-y-0.5 hover:shadow-soft transition-all disabled:opacity-45">
          <div className="w-12 h-12 text-white grid place-items-center font-display font-black" style={{backgroundColor: brand.primary_color}}>{initials(p.name)}</div>
          <div><div className="font-display font-bold text-2xl uppercase leading-none">{p.name}</div><div className="text-[9px] uppercase tracking-[.16em] text-black/40 mt-2">{p.status === 'calling' ? 'En llamada' : p.status === 'active' ? 'Activo' : 'Inactivo'}</div></div>
          <ChevronRight className="ml-auto" size={18}/>
        </button>)}
      </div>}
    </main>
  </div>
}

function MainPanel({ brand, participants, rotation, current, coveredBy, nextPreview, identity, history, online, onNext, onCall, onAttended, onStatus, onAdmin, onChangeBrand, loading }: any) {
  const isCurrent = current?.id === identity?.id
  const isCovering = isCurrent && !!coveredBy
  return <div className="min-h-screen bg-[#f3f4f2]">
    <Header brand={brand} online={online} onAdmin={onAdmin} onChangeBrand={onChangeBrand}/>
    <main className="max-w-[1110px] mx-auto px-5 py-11">
      <div className="flex items-end justify-between mb-5">
        <div><div className="text-[10px] tracking-[.2em] uppercase flex items-center gap-2" style={{color: brand.primary_color}}><span className="w-2 h-2 rounded-full" style={{backgroundColor: brand.primary_color}}/> Rotación activa</div><h1 className="font-display font-black text-7xl leading-none mt-2">Panel 0810</h1></div>
        <div className="hidden md:flex items-center gap-3 border bg-white px-4 py-3 min-w-[165px]"><UserRound size={20} style={{color: brand.primary_color}}/><div><div className="text-[7px] tracking-[.17em] uppercase text-black/40">Operando como</div><div className="font-display font-bold text-sm uppercase">{identity?.name}</div></div><button onClick={() => {sessionStorage.removeItem(`${sessionKey}.${brand.key}`); setTimeout(()=>window.location.reload(),0)}} className="ml-auto"><LogOut size={15}/></button></div>
      </div>
      <div className="bg-white border-l-4 px-4 py-3 text-[11px] text-black/55 mb-3" style={{borderLeftColor: brand.primary_color}}><Check size={14} className="inline mr-2" style={{color: brand.primary_color}}/>Cambio guardado y sincronizado con el equipo.</div>
      <section className="grid lg:grid-cols-[1fr_260px] min-h-[348px]">
        <div className="bg-[#090909] text-white p-10 md:p-14 relative overflow-hidden">
          <div className="absolute -right-20 -bottom-28 w-[500px] h-[500px] rounded-full border border-white/[.08]"/>
          <div className="absolute -right-8 -bottom-16 w-[360px] h-[360px] rounded-full border border-white/[.04]"/>
          <div className="relative z-10">
            <div className="flex items-center gap-2 text-[9px] tracking-[.2em] uppercase text-white/55"><span className="w-2 h-2 rounded-full bg-emerald-400"/> Canal activo <span className="text-white/20 ml-2">0810</span></div>
            <div className="text-[9px] tracking-[.2em] uppercase text-white/45 mt-10">Ahora le toca atender a</div>
            <div className="font-display font-black uppercase text-[clamp(4.2rem,8vw,7.8rem)] leading-[.82] tracking-[-.035em] mt-2 break-words">{current?.name || 'SIN TURNO'}</div>
            {isCovering && <div className="mt-7 inline-flex items-center gap-2 border border-white/15 bg-white/5 px-4 py-2 text-xs uppercase tracking-[.1em]"><PhoneCall size={15}/> Atendiendo por <strong>{coveredBy.name}</strong></div>}
            <div className="mt-9 border-l-2 pl-4" style={{borderColor: brand.primary_color}}><div className="text-[8px] tracking-[.18em] uppercase text-white/40">Próximo turno</div><div className="font-display font-bold text-xl uppercase mt-1">{nextPreview?.name || '—'}</div></div>
          </div>
        </div>
        <div className="text-white p-7 flex flex-col" style={{backgroundColor: brand.primary_color}}>
          <div className="font-display font-black text-[6.5rem] leading-none opacity-45">{String(rotation ? (participants.findIndex((p: Participant)=>p.id===current?.id)+1) : 0).padStart(2,'0')}</div>
          <div className="mt-3 text-[9px] tracking-[.2em] uppercase">Ronda en curso</div>
          <div className="text-[9px] opacity-60 mt-2">Actualizado {formatTime(rotation?.updated_at)}</div>
          <div className="mt-auto space-y-2">
            {isCurrent && <button disabled={loading} onClick={onNext} className="w-full bg-white/40 hover:bg-white/55 text-current px-4 py-4 text-[10px] font-bold uppercase tracking-[.08em]"><ArrowRight size={15} className="inline mr-2"/> Siguiente turno</button>}
            {isCurrent && !isCovering && <button disabled={loading} onClick={onCall} className="w-full border border-white/35 hover:bg-white/10 px-4 py-3 text-[10px] font-bold uppercase tracking-[.08em]"><PhoneCall size={15} className="inline mr-2"/> En llamada</button>}
            {isCovering && <button disabled={loading} onClick={onAttended} className="w-full bg-white text-black px-4 py-4 text-[10px] font-bold uppercase tracking-[.08em]"><UserCheck size={15} className="inline mr-2"/> Atendí por {coveredBy.name}</button>}
          </div>
          <div className="text-[9px] opacity-70 mt-5">{isCurrent ? `Solo ${identity?.name} puede avanzar.` : `Turno de ${current?.name || 'nadie'}.`}</div>
        </div>
      </section>
      <div className="grid lg:grid-cols-[250px_1fr_1.3fr] gap-3 mt-3">
        <StatusCard brand={brand} identity={identity} onStatus={onStatus} loading={loading}/>
        <TeamCard brand={brand} participants={participants} current={current}/>
        <HistoryCard brand={brand} history={history}/>
      </div>
    </main>
  </div>
}

function StatusCard({ brand, identity, onStatus, loading }: any) {
  return <Card title="Mi estado" icon={<UserRound size={19}/>}>
    <div className="flex items-center gap-3 mb-4"><div className="w-10 h-10 text-white grid place-items-center font-display font-bold" style={{backgroundColor: brand.primary_color}}>{initials(identity?.name || '')}</div><div><div className="font-display font-bold text-lg uppercase">{identity?.name}</div><div className="text-[8px] uppercase tracking-[.15em] text-black/40">Mi puesto</div></div></div>
    <div className="grid grid-cols-2 gap-2">
      <button disabled={loading || identity?.status==='active'} onClick={()=>onStatus('active')} className="border py-2 text-[9px] uppercase font-bold"><span className="inline-block w-2 h-2 rounded-full bg-emerald-500 mr-1"/> Activo</button>
      <button disabled={loading || identity?.status==='inactive'} onClick={()=>onStatus('inactive')} className="border py-2 text-[9px] uppercase font-bold"><span className="inline-block w-2 h-2 rounded-full bg-gray-400 mr-1"/> Inactivo</button>
    </div>
    {identity?.status==='calling' && <div className="mt-2 text-[9px] uppercase tracking-[.1em] border p-2 text-center">En llamada</div>}
  </Card>
}

function TeamCard({ brand, participants, current }: any) {
  return <Card title="Equipo" icon={<UserRound size={19}/>}>
    <div className="space-y-1 max-h-[245px] overflow-auto pr-1">{[...participants].sort((a,b)=>a.order_position-b.order_position).map((p:Participant,i)=><div key={p.id} className={`flex items-center gap-3 border-b last:border-0 py-2.5 ${p.id===current?.id?'font-bold':''}`}><span className="text-[8px] text-black/35 w-4">{String(i+1).padStart(2,'0')}</span><div className="font-display text-sm uppercase">{p.name}</div><span className={`ml-auto text-[7px] uppercase tracking-[.12em] px-2 py-1 ${p.status==='active'?'bg-emerald-50 text-emerald-700':p.status==='calling'?'bg-amber-50 text-amber-700':'bg-gray-100 text-gray-500'}`}>{statusLabel(p.status)}</span></div>)}</div>
  </Card>
}

function HistoryCard({ brand, history }: any) {
  return <Card title="Historial" icon={<History size={19}/>}>
    <div className="max-h-[250px] overflow-auto space-y-3 pr-1">{history.length===0 ? <div className="text-xs text-black/40">Todavía no hay movimientos.</div> : history.slice(0,40).map((h:TurnHistory)=><div key={h.id} className="border-b pb-2 text-[10px]"><span className="font-bold">{formatTime(h.created_at)}</span><span className="mx-2 text-black/25">·</span><span>{historyText(h, participantsFromHistory(history))}</span></div>)}</div>
  </Card>
}
function participantsFromHistory(_h: TurnHistory[]) { return new Map<string,string>() }
function historyText(h: TurnHistory, _map: Map<string,string>) {
  const who = h.participant?.name || 'Sistema'
  const rel = h.related_participant?.name
  return `${who} ${actionLabel(h.action)}${rel ? ` ${rel}` : ''}`
}
function Card({title,icon,children}:{title:string;icon:any;children:any}) {
  return <section className="bg-white border p-5"><div className="flex items-start justify-between border-b pb-3 mb-3"><div><div className="text-[8px] tracking-[.18em] uppercase text-black/40">Disponibilidad</div><div className="font-display font-bold text-2xl uppercase">{title}</div></div><div>{icon}</div></div>{children}</section>
}

function AdminPanel({ brand, participants, rotation, history, password, setPassword, unlocked, onUnlock, onExit, onRefresh, onNotice, loading }: any) {
  const [draft, setDraft] = useState('')
  const [editing, setEditing] = useState<string|null>(null)
  const [busy, setBusy] = useState(false)
  async function adminAction(fn:()=>Promise<any>) {
    setBusy(true); try { await fn(); await onRefresh(); onNotice('Cambio administrativo guardado.') } catch(e:any){ onNotice(e?.message || 'No se pudo completar la operación.','error') } finally { setBusy(false) }
  }
  if (!unlocked) return <div className="min-h-screen bg-[#f3f4f2]"><Header brand={brand} online onAdmin={()=>{}} onChangeBrand={onExit}/><main className="max-w-[600px] mx-auto px-5 py-20"><div className="text-[10px] uppercase tracking-[.2em]" style={{color:brand.primary_color}}>Acceso administrador</div><h1 className="font-display font-black text-7xl uppercase leading-[.8] mt-3">Administrar<br/>{brand.name}</h1><p className="text-sm text-black/50 mt-6">La contraseña solo protege este panel. El uso normal de la rueda no requiere contraseña.</p><form onSubmit={(e)=>{e.preventDefault();onUnlock()}} className="bg-white border p-6 mt-8"><label className="text-[9px] uppercase tracking-[.16em]">Contraseña</label><input autoFocus type="password" value={password} onChange={e=>setPassword(e.target.value)} className="w-full border mt-2 px-4 py-3 outline-none focus:ring-2" style={{'--tw-ring-color':brand.primary_color} as any}/><button disabled={loading} className="w-full text-white py-4 mt-3 text-xs font-bold uppercase" style={{backgroundColor:brand.primary_color}}>Entrar</button></form></main></div>
  return <div className="min-h-screen bg-[#f3f4f2]"><Header brand={brand} online onAdmin={()=>{}} onChangeBrand={onExit}/><main className="max-w-[1110px] mx-auto px-5 py-10">
    <div className="flex items-end justify-between gap-4"><div><div className="text-[10px] tracking-[.2em] uppercase" style={{color:brand.primary_color}}>Panel administrador</div><h1 className="font-display font-black text-7xl leading-[.8] uppercase mt-2">{brand.name}</h1></div><div className="flex gap-2"><button onClick={onRefresh} className="border bg-white px-3 py-2 text-[9px] uppercase"><RefreshCcw size={13} className="inline mr-1"/> Actualizar</button><button onClick={onExit} className="bg-black text-white px-3 py-2 text-[9px] uppercase">Salir</button></div></div>
    <div className="grid lg:grid-cols-[1fr_330px] gap-3 mt-8">
      <section className="bg-white border p-5">
        <div className="flex items-center justify-between border-b pb-3"><div><div className="text-[8px] tracking-[.18em] uppercase text-black/40">Equipo</div><div className="font-display font-bold text-2xl uppercase">Integrantes</div></div><span className="text-[9px] uppercase text-black/40">{participants.length} personas</span></div>
        <div className="mt-3 space-y-1">{[...participants].sort((a,b)=>a.order_position-b.order_position).map((p:Participant,i)=>{
          const ordered=[...participants].sort((a,b)=>a.order_position-b.order_position)
          const move=async(dir:number)=>{ const target=i+dir; if(target<0||target>=ordered.length)return; const ids=ordered.map(x=>x.id); [ids[i],ids[target]]=[ids[target],ids[i]]; await adminAction(()=>adminReorder(brand.id,password,ids)) }
          return <div key={p.id} className="flex items-center gap-3 border-b py-3"><span className="w-5 text-[9px] text-black/35">{String(i+1).padStart(2,'0')}</span><div className="font-display font-bold uppercase text-lg flex-1">{p.name}</div><span className="text-[8px] uppercase tracking-[.1em] mr-1">{statusLabel(p.status)}</span><div className="flex gap-1"><button disabled={busy||i===0} onClick={()=>move(-1)} className="border p-1.5 disabled:opacity-25" title="Subir"><ArrowUp size={12}/></button><button disabled={busy||i===ordered.length-1} onClick={()=>move(1)} className="border p-1.5 disabled:opacity-25" title="Bajar"><ArrowDown size={12}/></button><button onClick={()=>{setEditing(p.id);setDraft(p.name)}} className="border p-1.5"><Settings size={13}/></button><button onClick={()=>adminAction(()=>adminDeleteParticipant(brand.id,password,p.id))} disabled={busy} className="border p-1.5 text-red-700"><X size={13}/></button></div></div>
        })}</div>
        <div className="mt-5 flex gap-2"><input value={editing?draft:''} onChange={e=>setDraft(e.target.value)} placeholder="Nombre del nuevo integrante" className="border px-3 py-3 flex-1 text-sm"/><button disabled={!draft.trim() || busy} onClick={()=>adminAction(async()=>{await adminSaveParticipant(brand.id,password,editing,draft.trim(),editing ? participants.find((p:Participant)=>p.id===editing)?.order_position ?? participants.length+1 : participants.length+1); setDraft(''); setEditing(null)})} className="text-white px-4 text-[9px] font-bold uppercase" style={{backgroundColor:brand.primary_color}}>{editing?'Guardar':'Agregar'}</button></div>
      </section>
      <div className="space-y-3">
        <section className="bg-white border p-5"><div className="text-[8px] tracking-[.18em] uppercase text-black/40">Turno actual</div><div className="font-display font-black text-5xl uppercase mt-1">{participants.find((p:Participant)=>p.id===rotation?.current_participant_id)?.name || 'Sin turno'}</div><div className="grid grid-cols-2 gap-2 mt-4">{participants.filter((p:Participant)=>p.status!=='inactive').map((p:Participant)=><button key={p.id} onClick={()=>adminAction(()=>adminSetTurn(brand.id,password,p.id))} className="border px-2 py-2 text-[8px] uppercase hover:bg-black hover:text-white">{p.name}</button>)}</div></section>
        <section className="bg-white border p-5"><div className="text-[8px] tracking-[.18em] uppercase text-black/40">Controles</div><div className="grid gap-2 mt-3"><button onClick={()=>adminAction(()=>adminReset(brand.id,password))} className="border py-3 text-[9px] font-bold uppercase"><RefreshCcw size={13} className="inline mr-1"/> Reiniciar rueda</button><button onClick={()=>adminAction(()=>adminSetTurn(brand.id,password,participants.find((p:Participant)=>p.id===rotation?.current_participant_id)?.id || participants[0]?.id))} className="border py-3 text-[9px] font-bold uppercase">Recuperar estado</button></div></section>
        <section className="bg-white border p-5"><div className="text-[8px] tracking-[.18em] uppercase text-black/40">Estados</div><div className="mt-3 space-y-2">{participants.map((p:Participant)=><div key={p.id} className="flex gap-2 items-center"><span className="font-display uppercase text-sm flex-1">{p.name}</span><select value={p.status} onChange={e=>adminAction(()=>adminSetParticipantStatus(brand.id,password,p.id,e.target.value as ParticipantStatus))} className="border text-[9px] uppercase p-2"><option value="active">Activo</option><option value="inactive">Inactivo</option><option value="calling">En llamada</option></select></div>)}</div></section>
      </div>
    </div>
    <section className="bg-white border p-5 mt-3"><div className="flex justify-between"><div><div className="text-[8px] tracking-[.18em] uppercase text-black/40">Actividad reciente</div><div className="font-display font-bold text-2xl uppercase">Historial</div></div><History size={20}/></div><div className="mt-4 grid md:grid-cols-2 gap-x-8">{history.slice(0,80).map((h:TurnHistory)=><div key={h.id} className="border-b py-2 text-[10px]"><strong>{formatTime(h.created_at)}</strong><span className="mx-2 text-black/25">·</span>{historyText(h,new Map())}</div>)}</div></section>
  </main></div>
}

function statusLabel(s: ParticipantStatus) { return s==='active'?'Activo':s==='inactive'?'Inactivo':'En llamada' }
function actionLabel(a:string) { const m:any={turn_received:'recibió el turno',turn_advanced:'pasó el turno a',status_changed:'cambió su estado a',calling_started:'marcó EN LLAMADA; cubre a',attended_for:'ATENDIÓ POR'}; return m[a] || a.replaceAll('_',' ') }
function initials(name:string) { return name.split(/\s+/).filter(Boolean).slice(0,2).map(x=>x[0]).join('').toUpperCase() || '?' }
function formatTime(v?:string) { if(!v)return '—'; return new Intl.DateTimeFormat('es-AR',{hour:'2-digit',minute:'2-digit'}).format(new Date(v)) }
export default App
