-- ============================================================
-- Landing /diagnostico (pauta de Meta) — tabla de leads
-- Ejecutar una sola vez en el proyecto de Supabase de Dooku:
--   Supabase → SQL Editor → New query → pegar → Run
-- ============================================================

create table if not exists public.landing_leads (
    session_id      text primary key,           -- una fila por visita a la landing
    created_at      timestamptz not null default now(),
    updated_at      timestamptz not null default now(),
    ultimo_paso     text,                        -- intro / p1 / p2 / p3 / resultado
    p1_cuenta       text check (p1_cuenta in ('si', 'no')),
    p2_reputacion   text check (p2_reputacion in ('sin_mercadolider', 'mercadolider', 'gold', 'platinum')),
    p3_facturacion  text check (p3_facturacion in ('menos_6m', '6m_20m', '20m_60m', 'mas_60m')),
    p4_ticket       text check (p4_ticket in ('20k_45k', '45k_80k', 'mas_80k')),
    p5_skus         text check (p5_skus in ('10_50', '50_200', 'mas_200')),
    nivel           text check (nivel in ('A+', 'A', 'B', 'no_calificado')),
    click_whatsapp  boolean not null default false,
    click_web       boolean not null default false,
    utm_source      text,
    utm_medium      text,
    utm_campaign    text,
    utm_content     text,
    utm_term        text,
    fbclid          text,
    page_url        text,
    referrer        text,
    user_agent      text
);

create index if not exists landing_leads_created_idx on public.landing_leads (created_at desc);
create index if not exists landing_leads_nivel_idx   on public.landing_leads (nivel);

-- Solo la función del servidor (service_role) escribe; nadie lee desde el navegador
alter table public.landing_leads enable row level security;

-- Vista rápida: leads calificados ordenados por prioridad
create or replace view public.landing_leads_calificados with (security_invoker = true) as
select created_at, nivel, p2_reputacion, p3_facturacion, p4_ticket, p5_skus, click_whatsapp,
       utm_campaign, utm_content, utm_term
from public.landing_leads
where nivel in ('A+', 'A', 'B')
order by case nivel when 'A+' then 1 when 'A' then 2 else 3 end, created_at desc;

-- Embudo por anuncio: visitas → empezaron → calificados → WhatsApp
create or replace view public.landing_embudo with (security_invoker = true) as
select coalesce(utm_content, '(sin anuncio)') as anuncio,
       count(*)                                              as visitas,
       count(*) filter (where ultimo_paso <> 'intro')        as empezaron,
       count(*) filter (where nivel in ('A+','A','B'))       as calificados,
       count(*) filter (where nivel = 'no_calificado')       as no_calificados,
       count(*) filter (where click_whatsapp)                as whatsapp
from public.landing_leads
group by 1
order by visitas desc;

-- Las vistas tampoco se pueden leer con la clave pública
revoke all on public.landing_leads, public.landing_leads_calificados, public.landing_embudo from anon, authenticated;
