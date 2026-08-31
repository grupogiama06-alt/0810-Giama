# Rotación 0810 Multimarca — Peugeot + Fiat

Aplicación React + TypeScript + Vite + Tailwind + Supabase Realtime para gestionar dos ruedas 0810 independientes.

## 1. Requisitos

- Node.js 20+
- Un proyecto Supabase
- Navegador moderno

## 2. Instalar

```bash
npm install
```

## 3. Supabase

1. Crear un proyecto en Supabase.
2. Abrir **SQL Editor**.
3. Pegar y ejecutar `supabase_schema.sql`.
4. En **Project Settings → API**, copiar:
   - Project URL
   - anon public key
5. Crear `.env` en la raíz a partir de `.env.example`:

```env
VITE_SUPABASE_URL=https://TU-PROYECTO.supabase.co
VITE_SUPABASE_ANON_KEY=TU_ANON_KEY
```

6. Colocar los logos definitivos en:
   - `public/assets/peugeot-logo.png`
   - `public/assets/fiat-logo.png`

> En este ZIP se incluyen recortes de referencia extraídos de las capturas proporcionadas. Si tenés los archivos originales de los logos, reemplazalos por ellos sin cambiar esos nombres.

## 4. Equipo inicial

El SQL deja las dos marcas creadas pero sin participantes. Eso permite configurar cada rueda desde Administración.

Para cargar los ejemplos de la especificación, descomentá las dos secciones `starter team` del final de `supabase_schema.sql` y ejecutalas una vez.

## 5. Ejecutar localmente

```bash
npm run dev
```

Abrir la URL que muestra Vite.

## 6. Flujo

### Usuario normal

`Link → Marca → Nombre → Rueda`

No se solicita contraseña.

### Administrador

`Link → Marca → Administrar → incas5150 → Panel`

La contraseña no se almacena en el frontend: Supabase guarda un hash bcrypt y las RPC administrativas lo validan en PostgreSQL.

## 7. Seguridad y límite importante del acceso sin cuentas

La especificación pide que los participantes no tengan cuentas ni autenticación. Por eso la identidad del participante es una selección de nombre, no una identidad criptográficamente verificable. Esto significa que, en una aplicación pública, alguien que conozca el nombre podría intentar actuar como esa persona.

La consistencia de la rueda sí se protege en backend: las operaciones críticas usan RPC `SECURITY DEFINER` y `pg_advisory_xact_lock` por marca para evitar doble avance concurrente.

## 8. Netlify

El proyecto incluye `netlify.toml`.

En Netlify:
1. New site from Git / subir el repositorio.
2. Build command: `npm run build`
3. Publish directory: `dist`
4. Environment variables:
   - `VITE_SUPABASE_URL`
   - `VITE_SUPABASE_ANON_KEY`

## 9. Vercel

Importar el proyecto.
- Build: `npm run build`
- Output: `dist`
- Agregar las mismas variables de entorno.

## 10. Arquitectura

Una sola aplicación reutilizable. La marca se identifica por `brand_id`/`brand.key`.

Tablas principales:
- `brands`
- `participants`
- `rotation_state`
- `turn_history`
- `app_settings`

Las tres tablas operativas están agregadas a `supabase_realtime`.

## 11. Reglas de rueda implementadas

- Turno circular por orden.
- Solo el participante actual puede avanzar.
- Administrador puede avanzar la rueda.
- Participante inactivo no recibe turno.
- Si el actual pasa a inactivo, el backend busca el siguiente activo.
- `EN LLAMADA` pasa al siguiente activo y registra `ATENDIENDO POR`.
- `ATENDÍ POR` vuelve al participante cubierto.
- El cubridor queda registrado como `skip_next_participant_id` y se salta una sola vez en el siguiente avance.
- Se admite que haya varias personas con estado `calling`.
- Si no hay participantes activos, la RPC devuelve `NO HAY PARTICIPANTES ACTIVOS`.
- Peugeot y Fiat están aislados por `brand_id`.
