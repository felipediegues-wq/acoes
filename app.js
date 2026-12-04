// ====================================================================
// app.js — Portal de Ações v3 (Supabase + GitHub Pages) — layout A (computador) + C (celular)
// --------------------------------------------------------------------
//  Cadastros: Ativos, Carteiras · Lançamentos: Ordens, Proventos
//  Posição calculada a partir das ordens (preço médio padrão Receita)
//  Fechamento diário por carteira gravado no banco + gráficos de evolução
// ====================================================================

// ---------- compatibilidade com celulares mais antigos (iOS < 15.4) ----------
if (!Array.prototype.at) {
    Object.defineProperty(Array.prototype, 'at', {
        value: function (i) { i = Math.trunc(i) || 0; if (i < 0) i += this.length; return this[i]; },
        writable: true, configurable: true
    });
}

// ---------- qualquer erro aparece na tela (para conseguir diagnosticar pelo celular) ----------
function mostrarErro(msg) {
    const el = document.getElementById('aviso');
    if (!el) return;
    el.textContent = 'Erro: ' + msg;
    el.classList.remove('oculto');
}
window.addEventListener('error', (e) => (/docs\.google\.com/.test(e.filename || '') || (typeof planilhaEmVoo !== 'undefined' && planilhaEmVoo && /^Script error/i.test(e.message || ''))) ? null : mostrarErro((e.message || 'desconhecido') + (e.filename ? ` (${e.filename.split('/').pop()}:${e.lineno})` : '')));
window.addEventListener('unhandledrejection', (e) => mostrarErro(e.reason?.message || String(e.reason)));

// ---------- fetch com tempo limite: rede lenta não trava a tela ----------
// A brapi (plano gratuito) aceita só 1 consulta simultânea por conta: mais que isso volta HTTP 429.
// Por isso toda chamada à brapi passa por uma fila (uma por vez) e, se vier 429, espera e tenta de novo.
let filaBrapi = Promise.resolve();
let ultimoErroBrapi = null;   // { status, em } — usado para explicar o aviso na tela
const esperar = (ms) => new Promise(r => setTimeout(r, ms));

async function buscar(url, opcoes = {}, ms = 12000) {
    if (/^https:\/\/brapi\.dev\//.test(url)) {
        const vez = filaBrapi.then(() => buscarBrapiAgora(url, opcoes, ms));
        filaBrapi = vez.catch(() => {});
        return vez;
    }
    return buscarDireto(url, opcoes, ms);
}

// Plano gratuito: 1.000 consultas/mês. Se a brapi disser "limite atingido" mesmo consultando
// uma por vez, é a cota do mês: o portal pausa as consultas com token por 3 h (não gasta à toa).
const CHAVE_PAUSA = 'brapi_pausa_ate';
const usaToken = (url, opcoes) => /[?&]token=/.test(url) || !!opcoes?.headers?.Authorization;
const brapiPausada = () => Date.now() < (Number(lerLocal(CHAVE_PAUSA, 0)) || 0);
// Teto diário de consultas com token neste aparelho (a cota é janela móvel de 30 dias:
// 1.000 ÷ 30 ≈ 33/dia). Passou do teto, o automático para até amanhã; o botão atualizar libera +5.
const chaveUso = () => 'brapi_uso_' + new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });
const usoHoje = () => lerLocal(chaveUso(), { n: 0, extra: 0 });
const tetoDia = () => (Number(APP_CONFIG.BRAPI_LIMITE_DIA) || 40) + (usoHoje().extra || 0);
function liberarBrapi() {
    gravarLocal(CHAVE_PAUSA, 0);
    const u = usoHoje(); if (u.n >= tetoDia()) { u.extra = (u.extra || 0) + 5; gravarLocal(chaveUso(), u); }
}

async function buscarBrapiAgora(url, opcoes, ms) {
    const comToken = usaToken(url, opcoes);
    if (comToken && brapiPausada()) {
        ultimoErroBrapi = { status: 429, em: Date.now() };
        return new Response(null, { status: 429 });
    }
    if (comToken) {
        const u = usoHoje();
        if (u.n >= tetoDia()) { ultimoErroBrapi = { status: 'teto', em: Date.now() }; return new Response(null, { status: 429 }); }
        u.n++; gravarLocal(chaveUso(), u);
    }
    for (let tentativa = 0; ; tentativa++) {
        const res = await buscarDireto(url, opcoes, ms);
        if (res.ok) { ultimoErroBrapi = null; return res; }
        ultimoErroBrapi = { status: res.status, em: Date.now() };
        if (res.status !== 429) return res;
        const ra = Number(res.headers.get('Retry-After'));
        if (tentativa >= 1 || ra > 30) {                  // continua 429 sozinho na fila = cota do mês
            if (comToken) gravarLocal(CHAVE_PAUSA, Date.now() + 3 * 3600 * 1000);
            return res;
        }
        await esperar(ra > 0 ? ra * 1000 : 2000);
    }
}

function motivoBrapi(status) {
    const e = (status && ultimoErroBrapi?.status !== 'teto') ? { status } : ultimoErroBrapi;
    if (!e) return '';
    if (e.status === 'teto') return ` Hoje este aparelho já fez ${usoHoje().n} consultas à brapi (teto de ${tetoDia()}/dia para não estourar as 1.000/mês do plano gratuito). Volta amanhã; o botão atualizar libera mais 5.`;
    if (e.status === 401) return ' A brapi recusou o token (HTTP 401): ele pode ter expirado ou sido trocado — gere um novo em brapi.dev/dashboard e cole em Configurações.';
    if (e.status === 429) return ' A brapi respondeu "limite atingido" (HTTP 429): a cota do plano gratuito (1.000 consultas/mês) acabou — ela renova na data que aparece em brapi.dev/dashboard/billing. Até lá o portal tenta de novo a cada 3 h (ou quando você toca em atualizar).';
    if (e.status === 403) return ' A brapi disse que o plano não inclui esse dado (HTTP 403).';
    return ` A brapi respondeu HTTP ${e.status}.`;
}

async function buscarDireto(url, opcoes = {}, ms = 12000) {
    if (typeof AbortController === 'undefined') return fetch(url, opcoes);
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), ms);
    try { return await fetch(url, { ...opcoes, signal: ctrl.signal }); }
    catch (e) { throw e.name === 'AbortError' ? new Error('tempo esgotado') : e; }
    finally { clearTimeout(t); }
}

if (!window.supabase || !window.APP_CONFIG) {
    mostrarErro('não carregou ' + (!window.APP_CONFIG ? 'o config.js' : 'a biblioteca do Supabase (verifique a internet)'));
}
const sb = window.supabase.createClient(APP_CONFIG.SUPABASE_URL, APP_CONFIG.SUPABASE_KEY);

// ---------------- utilitários ----------------
const $ = (id) => document.getElementById(id);
const brl = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const num = (v, d = 2) => Number(v).toLocaleString('pt-BR', { minimumFractionDigits: d, maximumFractionDigits: d });
const qtdFmt = (v) => Number(v).toLocaleString('pt-BR', { maximumFractionDigits: 4 });
const pct = (v) => (v > 0.004 ? '+' : v < -0.004 ? '−' : '') + num(Math.abs(v)) + '%';
const classe = (v) => (v > 0 ? 'lucro' : v < 0 ? 'prejuizo' : '');
const dataBR = (iso) => iso ? iso.slice(0, 10).split('-').reverse().join('/') : '';
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const normTicker = (t) => String(t || '').trim().toUpperCase().replace(/\.SA$/, '').replace(/\s+/g, '');
const TIPOS_ATIVO = { ACAO: 'Ação', FII: 'FII', ETF: 'ETF', BDR: 'BDR', OUTRO: 'Outro' };

// Data/hora sempre no fuso de Brasília, independente do computador
function agoraSP(ms = Date.now()) {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', weekday: 'short', hour12: false
    }).formatToParts(new Date(ms)).map(x => [x.type, x.value]));
    return {
        data: `${p.year}-${p.month}-${p.day}`,
        minutos: (Number(p.hour) % 24) * 60 + Number(p.minute),
        diaUtil: !['Sat', 'Sun'].includes(p.weekday)
    };
}
const hojeSP = () => agoraSP().data;
function somaDias(iso, dias) {
    const d = new Date(iso + 'T12:00:00Z');
    d.setUTCDate(d.getUTCDate() + dias);
    return d.toISOString().slice(0, 10);
}

// ---------------- estado ----------------
const DB = { ativos: [], carteiras: [], ordens: [], dividendos: [], fechamentos: [] };
let COTACOES = {};
const ativoDe = (id) => DB.ativos.find(a => a.id === id);
const carteiraDe = (id) => DB.carteiras.find(c => c.id === id);

const TITULOS = {
    visao: 'Visão geral', evolucao: 'Evolução', graficos: 'Evolução dos ativos', ativo: 'Detalhe do ativo', ordens: 'Ordens', proventos: 'Proventos',
    ativos: 'Ativos', carteiras: 'Carteiras', config: 'Configurações', relatorios: 'Relatórios'
};
let abaAtual = 'visao';

// filtros compartilhados por Visão geral e Evolução
let filtroCarteira = '';   // '' = todas
let periodoDias = 0;       // 0 = tudo
let agruparAloc = 'ativo';

// cores fixas por posição na lista (gráficos e alocação)
let CORES = ['#5B9DFF', '#3FB97A', '#E8A23A', '#B58CF0', '#F2737B', '#4FC3D9', '#C9D46A', '#C49A85', '#EC7FB4', '#90A4AE'];

// ====================================================================
// TEMAS DE COR
//  As cores ficam em variáveis CSS (style.css / temas.css). Os gráficos leem
//  as mesmas variáveis por aqui (TC), então tudo muda junto.
// ====================================================================
const TEMAS = [
    { id: 'noturno',   nome: 'Noturno',       desc: 'escuro, o clássico' },
    { id: 'dia',       nome: 'Dia',           desc: 'claro e limpo' },
    { id: 'terminal',  nome: 'Terminal',      desc: 'âmbar, mesa de operações' },
    { id: 'oceano',    nome: 'Oceano',        desc: 'azul profundo e turquesa' },
    { id: 'canavial',  nome: 'Canavial',      desc: 'oliva e dourado' },
    { id: 'neon',      nome: 'Neon',          desc: 'synthwave anos 80' },
    { id: 'contraste', nome: 'Alto contraste', desc: 'máxima legibilidade' },
    { id: 'diaenoite', nome: 'Dia & Noite',   desc: 'claro das 6h às 18h', auto: true },
    { id: 'auto',      nome: 'Automático',    desc: 'segue o aparelho', auto: true }
];
const CHAVE_TEMA = 'tema_v1';
const TC = {};

function hexParaRgba(cor, alfa) {
    const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(String(cor).trim());
    return m ? `rgba(${parseInt(m[1], 16)},${parseInt(m[2], 16)},${parseInt(m[3], 16)},${alfa})` : cor;
}

function temaEfetivo(escolha) {
    if (escolha === 'auto') return window.matchMedia && matchMedia('(prefers-color-scheme: light)').matches ? 'dia' : 'noturno';
    if (escolha === 'diaenoite') { const m = agoraSP().minutos; return m >= 6 * 60 && m < 18 * 60 ? 'dia' : 'noturno'; }
    return TEMAS.some(t => t.id === escolha && !t.auto) ? escolha : 'noturno';
}

function lerCoresDoTema() {
    const s = getComputedStyle(document.documentElement);
    const v = (n) => s.getPropertyValue('--' + n).trim();
    Object.assign(TC, {
        fundo: v('bg'), topo: v('topo'), painel: v('painel'), texto: v('texto'), sutil: v('sutil'), sutil2: v('sutil2'),
        linha: v('linha'), borda: v('borda'), bordaForte: v('borda-forte'), azul: v('azul'), amarelo: v('amarelo'), roxo: v('roxo'),
        alta: v('alta'), baixa: v('baixa'), verdeTxt: v('verde-txt'), mono: v('mono'), sans: v('sans')
    });
    TC.azulA = hexParaRgba(TC.azul, .12); TC.altaA = hexParaRgba(TC.alta, .14); TC.baixaA = hexParaRgba(TC.baixa, .14);
    CORES = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(i => v('s' + i) || CORES[i - 1]);
    if (window.Chart) {
        Chart.defaults.color = TC.sutil;
        Chart.defaults.borderColor = TC.linha;
        Chart.defaults.font.family = TC.sans || "'IBM Plex Sans', system-ui, sans-serif";
    }
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', TC.topo || '#0E1116');
}

function aplicarTema(escolha, animar = false) {
    const efetivo = temaEfetivo(escolha);
    const html = document.documentElement;
    if (animar) { html.classList.add('trocando-tema'); setTimeout(() => html.classList.remove('trocando-tema'), 450); }
    html.setAttribute('data-tema', efetivo);
    lerCoresDoTema();
}

function escolherTema(escolha) {
    gravarLocal(CHAVE_TEMA, escolha);
    aplicarTema(escolha, true);
    desenharSeletorTemas();
    // redesenha tudo que tem cor calculada no JS (gráficos, barras, minigráficos)
    try { if (!$('tela-app').classList.contains('oculto')) { renderTudo(); renderMercado(); } } catch (e) { console.warn(e); }
}

// miniatura de cada tema, desenhada com as cores DELE (lidas aplicando o tema num elemento invisível)
function amostraTema(id) {
    const sonda = document.createElement('div');
    sonda.setAttribute('aria-hidden', 'true');
    sonda.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none';
    const casca = document.createElement('html');   // as variáveis de cada tema estão em html[data-tema]
    casca.setAttribute('data-tema', id);
    casca.appendChild(sonda);
    document.body.appendChild(casca);
    const s = getComputedStyle(casca);
    const c = (n) => s.getPropertyValue('--' + n).trim();
    const r = { bg: c('bg'), topo: c('topo'), painel: c('painel'), borda: c('borda'), azul: c('azul'), verde: c('verde'),
                alta: c('alta'), baixa: c('baixa'), texto: c('texto'), altaChip: c('alta-chip'), altaChipTxt: c('alta-chip-txt'), fundoPagina: c('fundo-pagina') };
    casca.remove();
    return r;
}

function desenharSeletorTemas() {
    const escolha = lerLocal(CHAVE_TEMA, 'noturno');
    const html = TEMAS.map(t => {
        const dupla = t.auto ? [amostraTema('dia'), amostraTema('noturno')] : [amostraTema(t.id)];
        const mini = (k) => `
            <div class="mb" style="background:${k.topo}"><i style="left:8px;background:${k.verde}"></i><i style="left:30px;width:12px;background:${k.texto};opacity:.35"></i></div>
            <div class="mp" style="background:${k.painel};border:1px solid ${k.borda}"></div>
            <span class="mc" style="background:${k.altaChip};color:${k.altaChipTxt}">+2,4%</span>
            <svg viewBox="0 0 100 40" preserveAspectRatio="none" aria-hidden="true">
                <polyline points="0,32 14,26 28,29 42,18 56,22 70,12 84,15 100,6" fill="none" stroke="${k.azul}" stroke-width="2.4" stroke-linejoin="round" vector-effect="non-scaling-stroke"></polyline>
                <polyline points="0,36 20,34 40,37 60,30 80,33 100,28" fill="none" stroke="${k.baixa}" stroke-width="1.6" stroke-dasharray="3 3" vector-effect="non-scaling-stroke"></polyline>
            </svg>`;
        const fundo = (k) => k.fundoPagina && k.fundoPagina !== 'var(--bg)' ? k.fundoPagina : k.bg;
        const preview = dupla.length === 2
            ? `<div class="tema-mini" style="background:linear-gradient(90deg, ${dupla[0].bg} 50%, ${dupla[1].bg} 50%)">
                   <div style="position:absolute;inset:0;clip-path:inset(0 50% 0 0)">${mini(dupla[0])}</div>
                   <div style="position:absolute;inset:0;clip-path:inset(0 0 0 50%)">${mini(dupla[1])}</div></div>`
            : `<div class="tema-mini" style="background:${fundo(dupla[0])}">${mini(dupla[0])}</div>`;
        return `<button type="button" class="tema-card" data-tema-escolha="${t.id}" aria-pressed="${t.id === escolha}">
            ${preview}
            <span class="tema-nome"><span>${t.nome}<br><small>${t.desc}</small></span><i class="tema-check" aria-hidden="true"></i></span>
        </button>`;
    }).join('');
    document.querySelectorAll('[data-grade-temas]').forEach(g => g.innerHTML = html);
}

function abrirTemas() { desenharSeletorTemas(); $('tema-pop').classList.remove('oculto'); $('btn-tema').setAttribute('aria-expanded', 'true'); }
function fecharTemas() { $('tema-pop').classList.add('oculto'); $('btn-tema').setAttribute('aria-expanded', 'false'); }
document.addEventListener('click', (e) => {
    if (e.target.closest('#btn-tema')) { $('tema-pop').classList.contains('oculto') ? abrirTemas() : fecharTemas(); return; }
    const card = e.target.closest('[data-tema-escolha]');
    if (card) { escolherTema(card.dataset.temaEscolha); return; }
    if (e.target.closest('[data-fechar-tema]')) { fecharTemas(); return; }
    if (!$('tema-pop').classList.contains('oculto') && !e.target.closest('#tema-pop')) fecharTemas();
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') fecharTemas(); });
// modos automáticos: reavaliar quando o aparelho muda de claro/escuro e a cada 5 min (Dia & Noite)
if (window.matchMedia) matchMedia('(prefers-color-scheme: light)').addEventListener?.('change', () => {
    if (lerLocal(CHAVE_TEMA, 'noturno') === 'auto') escolherTema('auto');
});
setInterval(() => {
    const esc = lerLocal(CHAVE_TEMA, 'noturno');
    if (esc === 'diaenoite' && temaEfetivo(esc) !== document.documentElement.getAttribute('data-tema')) escolherTema(esc);
}, 5 * 60 * 1000);
const cidsEscopo = () => new Set(filtroCarteira ? [filtroCarteira] : DB.carteiras.map(c => c.id));

// ====================================================================
// LOGIN
// ====================================================================
$('form-login').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('login-erro').textContent = '';
    const { error } = await sb.auth.signInWithPassword({
        email: $('login-email').value.trim(), password: $('login-senha').value
    });
    if (error) $('login-erro').textContent = 'Falha no login: ' + error.message;
});

sb.auth.onAuthStateChange((_evento, sessao) => {
    if (sessao) {
        $('tela-login').classList.add('oculto');
        $('tela-app').classList.remove('oculto');
        document.documentElement.classList.add('modo-app');   // no celular: só o meio da tela rola
        $('usuario-email').textContent = sessao.user.email;
        setTimeout(() => recarregarTudo(false), 0);
    } else {
        $('tela-app').classList.add('oculto');
        document.documentElement.classList.remove('modo-app');
        $('tela-login').classList.remove('oculto');
    }
});

// ====================================================================
// NAVEGAÇÃO
// ====================================================================
function mostrarAba(aba) {
    abaAtual = aba;
    document.querySelectorAll('.aba-conteudo').forEach(el => el.classList.remove('ativa'));
    document.querySelectorAll('.nav-principal a[data-aba], .nav-celular a[data-aba]')
        .forEach(el => el.classList.toggle('ativo', el.dataset.aba === aba));
    $('aba-' + aba).classList.add('ativa');
    $('titulo-pagina').textContent = TITULOS[aba];
    $('barra-filtros').classList.toggle('oculto', !['visao', 'evolucao', 'graficos', 'ativo', 'relatorios'].includes(aba));
    $('seg-periodo').classList.toggle('oculto', aba === 'relatorios');   // relatórios têm período próprio
    fecharMais();
    window.scrollTo(0, 0);
    document.querySelector('.conteudo').scrollTop = 0;   // no celular quem rola é o .conteudo
    renderGraficosVisiveis();   // gráfico precisa estar visível para medir o tamanho
}

function renderGraficosVisiveis() {
    if (abaAtual === 'visao') renderVisao();
    if (abaAtual === 'evolucao') renderEvolucao();
    if (abaAtual === 'graficos') renderGraficos();
    if (abaAtual === 'ativo') renderDetalheAtivo();
    if (abaAtual === 'relatorios') renderRelatorios();
}

function abrirMais() { $('menu-mais').classList.remove('oculto'); $('btn-mais').setAttribute('aria-expanded', 'true'); }
function fecharMais() { $('menu-mais').classList.add('oculto'); $('btn-mais').setAttribute('aria-expanded', 'false'); }
$('btn-mais').addEventListener('click', abrirMais);

// cliques de navegação (menu do topo, barra do celular, menu "Mais", engrenagem)
document.addEventListener('click', (e) => {
    const ver = e.target.closest('[data-ver-ativo]');
    if (ver) { e.preventDefault(); abrirDetalheAtivo(ver.dataset.verAtivo); return; }
    const link = e.target.closest('[data-aba]');
    if (link) { e.preventDefault(); mostrarAba(link.dataset.aba); return; }
    if (e.target.closest('[data-nova-ordem]')) {
        mostrarAba('ordens');
        cancelarEdicao('ordem');
        $('ordem-ativo-busca').focus();
        return;
    }
    if (e.target.closest('[data-fechar-mais]')) { fecharMais(); return; }
    if (e.target.closest('#btn-sair, [data-sair]')) { fecharMais(); sb.auth.signOut(); return; }

    const bCart = e.target.closest('[data-carteira-filtro]');
    if (bCart) {
        filtroCarteira = bCart.dataset.carteiraFiltro;
        desenharFiltroCarteira();
        renderGraficosVisiveis();
        return;
    }
    const bPer = e.target.closest('#seg-periodo [data-periodo]');
    if (bPer) {
        periodoDias = Number(bPer.dataset.periodo);
        document.querySelectorAll('#seg-periodo button').forEach(b => b.classList.toggle('ativo', b === bPer));
        renderGraficosVisiveis();
        return;
    }
    const bAgr = e.target.closest('#seg-agrupar [data-agrupar]');
    if (bAgr) {
        agruparAloc = bAgr.dataset.agrupar;
        document.querySelectorAll('#seg-agrupar button').forEach(b => b.classList.toggle('ativo', b === bAgr));
        renderVisao();
    }
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') fecharMais(); });

function desenharFiltroCarteira() {
    const itens = [{ id: '', nome: 'Todas' }, ...DB.carteiras];
    if (filtroCarteira && !DB.carteiras.some(c => c.id === filtroCarteira)) filtroCarteira = '';
    $('seg-carteira').innerHTML = itens.map(c =>
        `<button type="button" data-carteira-filtro="${c.id}" class="${c.id === filtroCarteira ? 'ativo' : ''}">${esc(c.nome)}</button>`
    ).join('');
}

function aviso(msg) {
    $('aviso').textContent = msg || '';
    $('aviso').classList.toggle('oculto', !msg);
}

// ====================================================================
// BANCO
// ====================================================================
async function carregarBanco() {
    const r = await Promise.all([
        sb.from('ativos').select('*').order('ticker'),
        sb.from('carteiras').select('*').order('nome'),
        sb.from('ordens').select('*').order('data_ordem').order('created_at'),
        sb.from('dividendos').select('*').order('data_pagamento', { ascending: false }),
        sb.from('fechamentos_carteira').select('*').order('data')
    ]);
    const erro = r.find(x => x.error)?.error;
    if (erro) throw erro;
    [DB.ativos, DB.carteiras, DB.ordens, DB.dividendos, DB.fechamentos] = r.map(x => x.data);
}

async function recarregarTudo(forcarCotacao) {
    if (forcarCotacao) liberarBrapi();
    const btn = $('btn-atualizar');
    btn.disabled = true;
    try {
        await carregarBanco();
    } catch (err) {
        console.error(err);
        aviso('Erro ao acessar o banco: ' + (err.message || err));
        btn.disabled = false;
        return;
    }
    // 1) mostra a tela na hora, com as últimas cotações guardadas neste aparelho
    try {
        preencherSelects();
        COTACOES = lerLocal(CHAVE_CACHE, {});
        atualizarInfoCotacao();
        renderTudo();
    } catch (err) {
        console.error(err);
        mostrarErro('ao montar a tela: ' + (err.message || err));
    }
    // 2) depois busca cotações novas e redesenha
    try {
        await atualizarCotacoes(forcarCotacao);
        await salvarFechamentos();
        renderTudo();
    } catch (err) {
        console.error(err);
        aviso('Cotações não atualizaram: ' + (err.message || err) + ' (mostrando os últimos valores guardados)');
    } finally {
        btn.disabled = false;
    }
    atualizarIndicadores(forcarCotacao).then(renderMercado).catch(e => console.warn(e));   // não segura a tela esperando
}

function renderTudo() {
    renderOrdens();
    renderProventos();
    renderAtivos();
    renderCarteiras();
    atualizarInfoOrdem();
    renderGraficosVisiveis();
}

$('btn-atualizar').addEventListener('click', () => recarregarTudo(true));

// ====================================================================
// COTAÇÕES — brapi.dev
// ====================================================================
const CHAVE_TOKEN = 'brapi_token';
const CHAVE_CACHE = 'cache_cotacoes_v2';

function lerLocal(chave, padrao) {
    try { return JSON.parse(localStorage.getItem(chave)) ?? padrao; } catch { return padrao; }
}
function gravarLocal(chave, valor) {
    try { localStorage.setItem(chave, JSON.stringify(valor)); } catch { /* navegador bloqueou */ }
}

const SEM_TOKEN = new Set(['PETR4', 'VALE3', 'MGLU3', 'ITUB4']);   // a brapi libera estes sem token
async function consultarBrapi(ticker) {
    const token = SEM_TOKEN.has(ticker) ? '' : lerLocal(CHAVE_TOKEN, '');
    const url = `https://brapi.dev/api/quote/${encodeURIComponent(ticker)}` + (token ? `?token=${encodeURIComponent(token)}` : '');
    const res = await buscar(url);
    if (!res.ok) { const er = new Error(`${ticker}: HTTP ${res.status}`); er.status = res.status; throw er; }
    const json = await res.json();
    const r = json.results && json.results[0];
    if (!r || r.regularMarketPrice == null) throw new Error(`${ticker}: sem cotação`);
    return r;
}

function tempoMs(t) {   // regularMarketTime pode vir como ISO ou número
    if (t == null) return null;
    if (typeof t === 'number') return t < 1e12 ? t * 1000 : t;
    const ms = Date.parse(t);
    return isNaN(ms) ? null : ms;
}

async function buscarCotacao(ticker) {
    const r = await consultarBrapi(ticker);
    return {
        preco: Number(r.regularMarketPrice),
        variacao: Number(r.regularMarketChangePercent || 0),
        anterior: r.regularMarketPreviousClose != null ? Number(r.regularMarketPreviousClose) : null,
        abertura: r.regularMarketOpen != null ? Number(r.regularMarketOpen) : null,
        maxima: r.regularMarketDayHigh != null ? Number(r.regularMarketDayHigh) : null,
        minima: r.regularMarketDayLow != null ? Number(r.regularMarketDayLow) : null,
        volume: r.regularMarketVolume != null ? Number(r.regularMarketVolume) : null,
        mercado: tempoMs(r.regularMarketTime),   // horário da cotação na B3
        em: Date.now()                           // horário em que buscamos
    };
}

function intervaloAutoMs() {
    return Math.max(5, Number(APP_CONFIG.ATUALIZAR_AUTO_MIN) || 30) * 60 * 1000;
}

function tickersEmUso() {
    // só busca cotação do que está em posição (economiza chamadas)
    const pos = calcularPosicoes();
    const t = new Set();
    for (const p of pos.values()) if (p.qtd > 0) t.add(normTicker(ativoDe(p.ativo_id)?.ticker));
    t.delete('');
    return [...t];
}

// ====================================================================
// COTAÇÕES — Planilha Google (GOOGLEFINANCE), intercalada com a brapi
//  A planilha tem uma linha por ticker (coluna A) e colunas com GOOGLEFINANCE.
//  Compartilhada como "qualquer pessoa com o link: leitor", o portal lê pela
//  consulta gviz em JSONP (tag <script>), que não depende de CORS e não tem cota.
//  Rodadas automáticas alternam: planilha → brapi → planilha…; o que uma fonte
//  não trouxer, a outra completa na mesma rodada. O botão atualizar usa a planilha primeiro.
// ====================================================================
const CHAVE_PLANILHA = 'planilha_cotacoes';
const CHAVE_VEZ = 'cotacao_vez';
const CHAVE_PLANILHA_TUDO = 'planilha_tudo_v1';
var planilhaEmVoo = 0;   // var: o tratador de erro global lê antes desta linha
let statusPlanilha = null;   // { em, ok, n, faltam:[], erro }

function idPlanilha() {
    const v = String(lerLocal(CHAVE_PLANILHA, '') || APP_CONFIG.PLANILHA_COTACOES || '').trim();
    const m = v.match(/\/d\/([a-zA-Z0-9_-]{20,})/);
    return m ? m[1] : (/^[a-zA-Z0-9_-]{20,}$/.test(v) ? v : '');
}

let seqJsonp = 0;
function lerPlanilhaGviz(id, ms = 15000) {
    return new Promise((ok, falha) => {
        const nome = '__planilha' + (++seqJsonp) + '_' + Date.now();
        const s = document.createElement('script');
        let t;
        const fim = (fn, x) => { clearTimeout(t); window[nome] = () => {}; s.remove(); planilhaEmVoo--; fn(x); };
        planilhaEmVoo++;
        t = setTimeout(() => fim(falha, new Error('a planilha não respondeu — está compartilhada como "qualquer pessoa com o link: leitor"?')), ms);
        window[nome] = (resp) => fim(ok, resp);
        s.onerror = () => fim(falha, new Error('não consegui abrir a planilha (confira o link e o compartilhamento)'));
        s.src = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(id)}/gviz/tq?headers=1&tqx=out:json;responseHandler:${nome}`;
        document.head.appendChild(s);
    });
}

function numPlanilha(x) {
    if (x == null || x === '') return null;
    if (typeof x === 'number') return isFinite(x) ? x : null;
    let s = String(x).trim().replace(/[^\d,.\-]/g, '');
    if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
    const n = Number(s);
    return s && isFinite(n) ? n : null;
}
function dataPlanilha(x) {   // "Date(2026,11,1,12,25,0)" (mês começa em 0), no fuso de Brasília
    const m = /Date\((\d+),(\d+),(\d+)(?:,(\d+),(\d+)(?:,(\d+))?)?\)/.exec(String(x || ''));
    if (!m) return null;
    const [, a, me, d, h = 0, mi = 0, se = 0] = m.map(Number);
    return Date.UTC(a, me, d, h + 3, mi, se);   // Brasília = UTC−3 (sem horário de verão)
}

function interpretarPlanilha(resp) {
    if (!resp || resp.status === 'error' || !resp.table) {
        const e = resp?.errors?.[0];
        throw new Error('planilha: ' + (e?.detailed_message || e?.message || 'resposta inválida'));
    }
    const cols = resp.table.cols.map(c => String(c.label || '').trim().toLowerCase()
        .normalize('NFD').replace(/[̀-ͯ]/g, ''));
    const col = (nomes, pos) => { for (const n of nomes) { const i = cols.indexOf(n); if (i >= 0) return i; } return pos; };
    const I = {
        t: col(['ticker', 'ativo'], 0), preco: col(['preco', 'price', 'cotacao'], 2), ant: col(['anterior', 'closeyest'], 3),
        ab: col(['abertura', 'priceopen'], 4), max: col(['maxima', 'high'], 5), min: col(['minima', 'low'], 6),
        vol: col(['volume'], 7), v: col(['variacao', 'changepct'], 8), h: col(['horario', 'tradetime'], 9)
    };
    const out = {};
    for (const row of resp.table.rows || []) {
        const cel = (i) => row.c?.[i] ? (row.c[i].v ?? row.c[i].f ?? null) : null;
        let t = normTicker(String(cel(I.t) ?? ''));
        if (!t) continue;
        if (t === 'IBOV' || t === 'BVSP') t = IBOV;
        const preco = numPlanilha(cel(I.preco));
        if (!preco) continue;                           // #N/A, vazio ou ainda carregando
        const anterior = numPlanilha(cel(I.ant));
        let variacao = numPlanilha(cel(I.v));
        if (variacao == null && anterior) variacao = (preco / anterior - 1) * 100;
        out[t] = {
            preco, variacao: variacao ?? 0, anterior,
            abertura: numPlanilha(cel(I.ab)), maxima: numPlanilha(cel(I.max)), minima: numPlanilha(cel(I.min)),
            volume: numPlanilha(cel(I.vol)), mercado: dataPlanilha(cel(I.h)), em: Date.now(), fonte: 'planilha'
        };
    }
    return out;
}

async function cotarViaPlanilha(lista) {
    const id = idPlanilha();
    const r = { ok: {}, erro: '' };
    if (!id) return r;
    try {
        const tudo = interpretarPlanilha(await lerPlanilhaGviz(id));
        gravarLocal(CHAVE_PLANILHA_TUDO, { em: Date.now(), itens: tudo });   // usado também em "Mercado hoje"
        for (const t of lista) if (tudo[t]) r.ok[t] = tudo[t];
        statusPlanilha = { em: Date.now(), ok: true, n: Object.keys(tudo).length,
                           faltam: [...tickersEmUso(), IBOV].filter(t => !tudo[t]) };
    } catch (e) {
        r.erro = e.message;
        statusPlanilha = { em: Date.now(), ok: false, erro: e.message, faltam: [] };
    }
    return r;
}

async function cotarViaBrapi(lista) {
    const r = { ok: {}, semRede: 0, status: 0, falhas: [] };
    for (let i = 0; i < lista.length; i += 4) {          // a fila do buscar() faz uma de cada vez
        const lote = lista.slice(i, i + 4);
        const resp = await Promise.allSettled(lote.map(buscarCotacao));
        resp.forEach((x, k) => {
            if (x.status === 'fulfilled') r.ok[lote[k]] = { ...x.value, fonte: 'brapi' };
            else {
                r.falhas.push(lote[k]);
                if (x.reason?.status && !r.status) r.status = x.reason.status;
                if (/tempo esgotado|Failed to fetch|NetworkError|Load failed/i.test(x.reason?.message || '')) r.semRede++;
            }
        });
    }
    return r;
}

// fica com a cotação mais recente (pelo horário do pregão) quando as duas fontes divergem
function maisRecente(velha, nova) {
    if (!velha || !velha.mercado || !nova.mercado) return nova;
    if (velha.mercado > nova.mercado + 60 * 1000 && hojeSP() === new Date(velha.mercado).toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' }))
        return { ...velha, em: nova.em };
    return nova;
}

async function atualizarCotacoes(forcar) {
    const cache = lerLocal(CHAVE_CACHE, {});
    const tickers = [...tickersEmUso(), IBOV];   // o Ibovespa vem junto
    const pendentes = tickers.filter(t => forcar || !cache[t] || Date.now() - cache[t].em > intervaloAutoMs());
    let faltam = [...pendentes], rb = null, erroPlanilha = '';

    if (pendentes.length) {
        const temPlanilha = !!idPlanilha();
        const vez = lerLocal(CHAVE_VEZ, 'planilha');
        const ordem = !temPlanilha ? ['brapi'] : (forcar || vez !== 'brapi') ? ['planilha', 'brapi'] : ['brapi', 'planilha'];
        if (temPlanilha && !forcar) gravarLocal(CHAVE_VEZ, vez === 'brapi' ? 'planilha' : 'brapi');
        for (const fonte of ordem) {
            if (!faltam.length) break;
            let ok;
            if (fonte === 'planilha') { const r = await cotarViaPlanilha(faltam); ok = r.ok; erroPlanilha = r.erro; }
            else { rb = await cotarViaBrapi(faltam); ok = rb.ok; }
            for (const [t, q] of Object.entries(ok)) cache[t] = maisRecente(cache[t], q);
            faltam = faltam.filter(t => !ok[t]);
        }
    }
    gravarLocal(CHAVE_CACHE, cache);
    COTACOES = cache;
    for (const t of pendentes) if (cache[t] && !faltam.includes(t)) registrarIntradia(t, cache[t]);
    atualizarInfoCotacao();
    renderIbovTopo();
    renderStatusPlanilha();

    ibovIndisponivel = faltam.includes(IBOV);
    const falhas = faltam.filter(t => t !== IBOV);
    const semRede = rb ? rb.semRede : 0;
    const extraPlanilha = erroPlanilha ? ` Planilha: ${erroPlanilha}.` : '';
    if (falhas.length && semRede >= falhas.length && !idPlanilha()) {
        aviso(`A brapi não respondeu a tempo (${falhas.join(', ')}) — internet lenta ou instável? Mostrando os últimos valores guardados; toque em atualizar para tentar de novo.`);
    } else if (falhas.length) {
        const token = lerLocal(CHAVE_TOKEN, '');
        const motivo = rb?.status ? motivoBrapi(rb.status) : '';
        const dica = idPlanilha() && !erroPlanilha ? ` Acrescente ${falhas.length > 1 ? 'esses tickers' : 'esse ticker'} na planilha de cotações.` : '';
        aviso(`Não consegui cotar: ${falhas.join(', ')}.` + dica + extraPlanilha +
              (!token ? ' Sem token da brapi só PETR4, VALE3, MGLU3 e ITUB4 funcionam na brapi.'
                      : motivo || (dica ? '' : ' Confira se o ticker existe na B3.')) +
              ' (usando último valor guardado, se houver)');
    } else {
        aviso('');
    }
}

function renderStatusPlanilha() {
    const el = $('cfg-planilha-status');
    if (!el) return;
    if (!idPlanilha()) { el.textContent = 'Nenhuma planilha configurada — usando só a brapi.'; el.className = 'sutil largo'; return; }
    const s = statusPlanilha;
    if (!s) { el.textContent = 'Planilha configurada — será lida na próxima atualização.'; el.className = 'sutil largo'; return; }
    el.className = 'sutil largo ' + (s.ok ? (s.faltam.length ? 'aviso-texto' : 'lucro') : 'prejuizo');
    el.textContent = s.ok
        ? `Lida ${quandoSP(s.em)}: ${s.n} ticker(s) com cotação.` + (s.faltam.length ? ` Faltam na planilha: ${s.faltam.map(t => t === IBOV ? 'IBOV' : t).join(', ')}.` : ' Todos os seus ativos estão nela.')
        : `Erro ao ler ${quandoSP(s.em)}: ${s.erro}`;
}

// ====================================================================
// MERCADO: Ibovespa e maiores altas/baixas
//  Ibovespa: /api/quote/^BVSP (mesma consulta das ações).
//  Altas/baixas: 1 chamada que traz as 200 maiores empresas da B3 com a variação
//  do dia; o portal filtra pelas ações do Ibovespa (lista no config.js).
//  Tenta o screener (v2) e, se o plano não permitir, a listagem antiga (v1).
// ====================================================================
const IBOV = '^BVSP';
const CHAVE_MERCADO = 'cache_mercado_v1';
let ibovIndisponivel = false;
let MERCADO = lerLocal(CHAVE_MERCADO, null);   // { em, itens:[{t,nome,preco,v}], fonte } ou { em, erro }

async function buscarListaB3() {
    const token = lerLocal(CHAVE_TOKEN, '');
    const erros = [];
    // 1) screener v2
    try {
        const url = 'https://brapi.dev/api/v2/stocks/screener?type=stock&sortBy=marketCap&sortOrder=desc&limit=200';
        const res = await buscar(url, token ? { headers: { Authorization: 'Bearer ' + token } } : {});
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const j = await res.json();
        const itens = (j.results || []).map(r => ({
            t: normTicker(r.symbol), nome: r.name || r.longName || '',
            preco: Number(r.quote?.lastPrice), v: Number(r.quote?.changePercent), vol: Number(r.quote?.volume) || 0
        })).filter(x => x.t && isFinite(x.preco) && isFinite(x.v));
        if (itens.length) return { itens, fonte: 'v2' };
        throw new Error('lista vazia');
    } catch (e) { erros.push('screener: ' + e.message); }
    // 2) listagem v1
    try {
        const url = 'https://brapi.dev/api/quote/list?type=stock&sortBy=market_cap_basic&sortOrder=desc&limit=200' +
                    (token ? '&token=' + encodeURIComponent(token) : '');
        const res = await buscar(url);
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const j = await res.json();
        const itens = (j.stocks || []).map(s => ({
            t: normTicker(s.stock), nome: s.name || '', preco: Number(s.close), v: Number(s.change), vol: Number(s.volume) || 0
        })).filter(x => x.t && isFinite(x.preco) && isFinite(x.v));
        if (itens.length) return { itens, fonte: 'v1' };
        throw new Error('lista vazia');
    } catch (e) { erros.push('lista: ' + e.message); }
    throw new Error(erros.join(' · '));
}

async function atualizarMercado(forcar) {
    const valido = MERCADO && Date.now() - MERCADO.em < Math.max(intervaloAutoMs(), 2 * 3600 * 1000);   // 1 consulta a cada 2 h
    if (!forcar && valido) return;
    if (!forcar && MERCADO && !janelaAutomatica() && MERCADO.itens) return;   // fora do pregão a lista não muda
    try {
        const r = await buscarListaB3();
        MERCADO = { em: Date.now(), ...r };
    } catch (e) {
        console.warn('Maiores altas/baixas indisponível:', e.message);
        MERCADO = MERCADO?.itens ? { ...MERCADO, erroRecente: e.message } : { em: Date.now(), erro: e.message };
    }
    gravarLocal(CHAVE_MERCADO, MERCADO);
}

// ---------------- Dólar comercial e IPCA-15 ----------------
const CHAVE_IND = 'cache_indicadores_v1';
let INDICADORES = lerLocal(CHAVE_IND, {});   // { dolar:{preco,v,em,fonte}|{erro}, ipca15:{mes,valor,acum12,em}|{erro} }

async function atualizarDolar(forcar) {
    const d = INDICADORES.dolar;
    if (!forcar && d?.preco && (Date.now() - d.em < intervaloAutoMs() || !janelaAutomatica())) return;
    const erros = [];
    try {   // 1) AwesomeAPI (gratuita)
        const tk = APP_CONFIG.AWESOMEAPI_TOKEN ? '?token=' + encodeURIComponent(APP_CONFIG.AWESOMEAPI_TOKEN) : '';
        const res = await buscar('https://economia.awesomeapi.com.br/json/last/USD-BRL' + tk);
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const q = (await res.json()).USDBRL;
        const preco = Number(q?.bid);
        if (!isFinite(preco) || !preco) throw new Error('sem cotação');
        INDICADORES.dolar = { preco, v: Number(q.pctChange) || 0, em: Date.now(), fonte: 'AwesomeAPI' };
    } catch (e) {
        erros.push('AwesomeAPI: ' + e.message);
        try {   // 2) brapi
            const token = lerLocal(CHAVE_TOKEN, '');
            const res = await buscar('https://brapi.dev/api/v2/currency?currency=USD-BRL' + (token ? '&token=' + encodeURIComponent(token) : ''));
            if (!res.ok) throw new Error('HTTP ' + res.status);
            const q = (await res.json()).currency?.[0];
            const preco = Number(q?.bidPrice ?? q?.askPrice);
            if (!isFinite(preco) || !preco) throw new Error('sem cotação');
            INDICADORES.dolar = { preco, v: Number(q.percentageChange ?? q.bidVariation) || 0, em: Date.now(), fonte: 'brapi' };
        } catch (e2) {
            erros.push('brapi: ' + e2.message);
            INDICADORES.dolar = d?.preco ? { ...d, erroRecente: erros.join(' · ') } : { erro: erros.join(' · '), em: Date.now() };
        }
    }
    gravarLocal(CHAVE_IND, INDICADORES);
}

async function atualizarIpca15(forcar) {
    const i = INDICADORES.ipca15;
    if (!forcar && i?.valor != null && Date.now() - i.em < 12 * 3600 * 1000) return;   // sai uma vez por mês: confere 2x por dia
    try {
        const serie = Number(APP_CONFIG.SERIE_IPCA15) || 7478;
        const res = await buscar(`https://api.bcb.gov.br/dados/serie/bcdata.sgs.${serie}/dados/ultimos/12?formato=json`);
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const lista = (await res.json()).map(x => ({ data: x.data, v: Number(String(x.valor).replace(',', '.')) })).filter(x => isFinite(x.v));
        if (!lista.length) throw new Error('série vazia');
        const ult = lista.at(-1);
        const [, mm, aaaa] = ult.data.split('/');
        const acum12 = lista.length >= 12 ? (lista.slice(-12).reduce((f, x) => f * (1 + x.v / 100), 1) - 1) * 100 : null;
        INDICADORES.ipca15 = { mes: `${mm}/${aaaa}`, valor: ult.v, acum12, em: Date.now() };
    } catch (e) {
        INDICADORES.ipca15 = i?.valor != null ? { ...i, erroRecente: e.message } : { erro: e.message, em: Date.now() };
    }
    gravarLocal(CHAVE_IND, INDICADORES);
}

const MESES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
const mesCurto = (mmaaaa) => { const [m, a] = mmaaaa.split('/'); return `${MESES[Number(m) - 1]}/${a.slice(2)}`; };
const bilhoes = (v) => v >= 1e9 ? 'R$ ' + num(v / 1e9, 1) + ' bi' : 'R$ ' + num(v / 1e6, 0) + ' mi';

async function atualizarIndicadores(forcar) {
    await Promise.all([atualizarMercado(forcar), atualizarDolar(forcar), atualizarIpca15(forcar)]);
}

function renderIbovTopo() {
    const c = COTACOES[IBOV];
    if (!$('ibov-topo')) return;   // espaço opcional no topo (removido do layout atual)
    $('ibov-topo').innerHTML = c
        ? `IBOV ${num(c.preco, 0)} <span class="${classe(c.variacao)}">${seta(c.variacao)}${pct(c.variacao)}</span>`
        : '';
}

function renderMercado() {
    renderIbovTopo();
    // ---------- Indicadores: Ibovespa, dólar, volume, IPCA-15 ----------
    const c = COTACOES[IBOV];
    const d = INDICADORES.dolar, ip = INDICADORES.ipca15;
    const FM = fonteMercado();
    const volume = FM?.itens ? FM.itens.reduce((s, x) => s + (x.vol || 0) * x.preco, 0) : 0;
    const linhaInd = (nome, valor, detalhe, titulo = '') => `
        <div class="ind-item" ${titulo ? `title="${esc(titulo)}"` : ''}>
            <span class="ind-nome">${nome}</span>
            <span class="ind-valor">${valor}</span>
            <span class="ind-det">${detalhe}</span>
        </div>`;
    const indisp = (msg) => `<span class="sutil">${msg}</span>`;
    $('ibov-box').innerHTML = `
        <span class="rotulo">Indicadores</span>
        ${linhaInd('Ibovespa',
            c ? `${num(c.preco, 0)} <small class="sutil">pts</small>` : indisp(ibovIndisponivel ? 'indisponível' : '…'),
            c ? `<span class="${classe(c.variacao)}">${seta(c.variacao)}${pct(c.variacao)}</span>` : '',
            c?.anterior ? `Fechamento anterior: ${num(c.anterior, 0)} pts · cotação de ${horaSP(c.mercado || c.em)}` : '')}
        ${linhaInd('Dólar comercial',
            d?.preco ? `R$ ${num(d.preco, 4)}` : indisp(d?.erro ? 'indisponível' : '…'),
            d?.preco ? `<span class="${classe(d.v)}">${seta(d.v)}${pct(d.v)}</span>` : '',
            d?.preco ? `À vista, compra · ${d.fonte} · ${horaSP(d.em)}` : (d?.erro || ''))}
        ${linhaInd('Volume financeiro',
            volume > 0 ? bilhoes(volume) : indisp(MERCADO?.erro || !FM ? 'indisponível' : '…'),
            volume > 0 ? `<small class="sutil">${FM.hoje ? 'aprox.' : 'de ' + dataBR(FM.dia).slice(0, 5)}</small>` : '',
            `Soma de volume × preço das ${FM?.itens?.length || 0} ações da lista (${FM?.fonte || '—'}) — aproximação do volume da bolsa`)}
        ${linhaInd(ip?.mes ? `IPCA-15 <small class="sutil">${mesCurto(ip.mes)}</small>` : 'IPCA-15',
            ip?.valor != null ? `${num(ip.valor)}%` : indisp(ip?.erro ? 'indisponível' : '…'),
            ip?.acum12 != null ? `<small class="sutil">12m</small> ${num(ip.acum12)}%` : '',
            ip?.erro ? 'Banco Central: ' + ip.erro : 'Prévia da inflação (IBGE), variação no mês · fonte: Banco Central (SGS)')}`;

    // ---------- maiores altas / baixas ----------
    if (!FM && !MERCADO) { $('lista-altas').innerHTML = $('lista-baixas').innerHTML = '<p class="mercado-aviso">Carregando…</p>'; return; }
    if (!FM) {
        const msg = `<p class="mercado-aviso">A lista não veio da brapi (${esc(MERCADO.erro)}). ` +
            (lerLocal(CHAVE_TOKEN, '') ? 'Provavelmente o seu plano da brapi não libera essa consulta.' : 'Cadastre o token da brapi em Configurações.') + '</p>';
        $('lista-altas').innerHTML = msg; $('lista-baixas').innerHTML = '';
        $('mercado-info').textContent = '';
        return;
    }
    const indice = new Set((APP_CONFIG.IBOVESPA || []).map(normTicker));
    let base = FM.itens.filter(x => indice.has(x.t));
    let rotulo = 'Ibovespa';
    if (base.length < 10) { base = FM.itens; rotulo = FM.fonte === 'brapi' ? '200 maiores da B3' : 'ações da planilha'; }
    const ordenado = [...base].sort((a, b) => b.v - a.v);
    const altas = ordenado.filter(x => x.v > 0).slice(0, 5);
    const baixas = ordenado.filter(x => x.v < 0).reverse().slice(0, 5);
    const minhas = new Set([...calcularPosicoes().values()].filter(p => p.qtd > 0).map(p => normTicker(ativoDe(p.ativo_id)?.ticker)));
    const item = (x) => `<div class="mov-item">
            <span class="nome"><strong><a href="#" class="link-ativo" data-ver-ativo="${esc(x.t)}">${esc(x.t)}</a></strong>${minhas.has(x.t) ? '<span class="na-carteira">na carteira</span>' : `<small>${esc(x.nome)}</small>`}</span>
            <span class="preco">${num(x.preco)}</span>
            <span class="var ${classe(x.v)}">${seta(x.v)}${pct(x.v)}</span>
        </div>`;
    $('lista-altas').innerHTML = altas.map(item).join('') || '<p class="mercado-aviso">Nenhuma ação em alta.</p>';
    $('lista-baixas').innerHTML = baixas.map(item).join('') || '<p class="mercado-aviso">Nenhuma ação em baixa.</p>';
    document.querySelectorAll('.mov-col h3')[0].textContent = `Maiores altas · ${rotulo}`;
    document.querySelectorAll('.mov-col h3')[1].textContent = `Maiores baixas · ${rotulo}`;
    const info = $('mercado-info');
    info.textContent = `${base.length} ações · ${FM.fonte} · ` + (FM.hoje ? `atualizado ${horaSP(FM.em)}` :
        `DADOS DE ${dataBR(FM.dia).slice(0, 5)} às ${horaSP(FM.em)} — desatualizado` +
        (FM.fonte === 'brapi' ? ' (a brapi está sem cota; ponha as ações do Ibovespa na planilha para atualizar por ela)' : ''));
    info.classList.toggle('aviso-texto', !FM.hoje);
}

// lista para "maiores altas/baixas": a mais recente entre a brapi e a planilha
// (a planilha serve quando tem pelo menos 10 ações do Ibovespa)
function fonteMercado() {
    const indice = new Set((APP_CONFIG.IBOVESPA || []).map(normTicker));
    const nomes = new Map((MERCADO?.itens || []).map(x => [x.t, x.nome]));
    for (const a of DB.ativos) if (!nomes.has(normTicker(a.ticker))) nomes.set(normTicker(a.ticker), a.nome || '');
    const PL = lerLocal(CHAVE_PLANILHA_TUDO, null);
    const plItens = PL?.itens ? Object.entries(PL.itens).filter(([t]) => t !== IBOV)
        .map(([t, q]) => ({ t, nome: nomes.get(t) || '', preco: q.preco, v: q.variacao, vol: q.volume || 0 })) : [];
    const brapiOk = MERCADO?.itens?.length && !MERCADO.erro;
    const plOk = plItens.filter(x => indice.has(x.t)).length >= 10;
    let F = null;
    if (plOk && (!brapiOk || PL.em >= MERCADO.em)) F = { itens: plItens, em: PL.em, fonte: 'planilha Google' };
    else if (brapiOk) F = { itens: MERCADO.itens, em: MERCADO.em, fonte: 'brapi' };
    if (!F) return null;
    F.dia = new Date(F.em).toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });
    F.hoje = F.dia === hojeSP();
    return F;
}

// ====================================================================
// ATUALIZAÇÃO AUTOMÁTICA
//  seg–sex das 10h às 19h30 (Brasília), com a aba visível.
//  Depois das 18h40 a cotação já é a de fechamento → grava o fechamento do dia.
// ====================================================================
const FECHAMENTO_MIN = 18 * 60 + 40;   // a partir de 18:40 considera o pregão encerrado (cotação tem atraso)

function janelaAutomatica() {
    const a = agoraSP();
    return a.diaUtil && a.minutos >= 10 * 60 && a.minutos <= 19 * 60 + 30;
}
function pregaoAberto() {
    const a = agoraSP();
    return a.diaUtil && a.minutos >= 10 * 60 && a.minutos < FECHAMENTO_MIN;
}

const quandoSP = (ms) => (new Date(ms).toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' }) === new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' })
    ? 'às ' : 'em ' + new Date(ms).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', timeZone: 'America/Sao_Paulo' }) + ' às ') + horaSP(ms);
const horaSP = (ms) => new Date(ms).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo' });
let horaCotacao = '';   // usado também no topo da Visão geral do celular

// ---------- cotação "de ontem" (atraso da brapi no início do pregão) ----------
// No plano gratuito a brapi atrasa ~30 min: logo depois das 10h ela ainda entrega
// o fechamento e a variação do dia anterior, com horário de hoje.
// Detecta assim: pregão aberto + preço igual ao último fechamento gravado (dia anterior)
// + variação diferente de zero  → é o dado de ontem.
const INICIO_CONFIAVEL_MIN = 10 * 60 + 45;   // depois das 10:45 o dado atrasado já é do pregão de hoje

function fechamentoAnteriorSalvo(t) {
    const ontem = somaDias(hojeSP(), -1);
    for (let i = DB.fechamentos.length - 1; i >= 0; i--) {
        const f = DB.fechamentos[i];
        if (f.data <= ontem && f.precos?.[t] != null) return Number(f.precos[t]);
    }
    return null;
}

function cotacaoDeOntem(t) {
    const c = COTACOES[t], a = agoraSP();
    if (!c || !a.diaUtil || a.minutos < 10 * 60 || a.minutos >= FECHAMENTO_MIN) return false;
    const ant = fechamentoAnteriorSalvo(t);
    if (ant != null) return Math.abs(c.preco - ant) < 0.005 && Math.abs(c.variacao) > 0.005;
    return a.minutos < INICIO_CONFIAVEL_MIN;   // sem fechamento gravado: no começo do pregão, assume que ainda é o de ontem
}

function atualizarInfoCotacao() {
    const el = $('info-cotacao');
    const tickers = tickersEmUso();
    const horarios = tickers.map(t => COTACOES[t]?.em).filter(Boolean);
    if (!horarios.length) { el.textContent = ''; horaCotacao = ''; return; }
    const maisAntiga = Math.min(...horarios);
    horaCotacao = horaSP(maisAntiga);
    const auto = janelaAutomatica();
    const deOntem = tickers.filter(cotacaoDeOntem);
    el.classList.toggle('auto', auto && !deOntem.length);
    el.classList.toggle('atrasada', deOntem.length > 0);
    if (deOntem.length) {
        el.textContent = deOntem.length === tickers.length ? 'Cotações ainda de ontem' : `${deOntem.length} cotação(ões) ainda de ontem`;
        el.title = 'A brapi gratuita tem ~30 min de atraso: no início do pregão ela ainda mostra o fechamento e a variação de ontem. ' +
                   `Buscado às ${horaCotacao}; tenta de novo a cada ${Math.round(intervaloAutoMs() / 60000)} min.`;
    } else {
        el.textContent = auto ? `Cotações ${horaCotacao}` : `${horaCotacao} · fechado`;
        el.title = auto ? `Buscado às ${horaCotacao} (a brapi gratuita tem ~30 min de atraso) · próxima busca por volta de ${horaSP(maisAntiga + intervaloAutoMs())}` : 'Pregão fechado';
    }
}

let autoRodando = false;
async function cicloAutomatico() {
    if (autoRodando || document.hidden || $('tela-app').classList.contains('oculto') || !DB.ordens.length) return;
    if (!janelaAutomatica()) { atualizarInfoCotacao(); return; }
    autoRodando = true;
    try {
        await atualizarCotacoes(false);       // só busca o que venceu
        await salvarFechamentos();
        await atualizarIndicadores(false);
        renderAtivos();
        renderCarteiras();
        renderGraficosVisiveis();
    } catch (err) {
        console.error('Atualização automática falhou:', err);
    } finally {
        autoRodando = false;
    }
}
setInterval(cicloAutomatico, 60 * 1000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) cicloAutomatico(); });

// ====================================================================
// CÁLCULO DA POSIÇÃO (por carteira + ativo)
//  - Compra: custo += qtd*preço + taxas; PM = custo / qtd
//  - Venda : PM não muda; lucro realizado = qtd*(preço - PM) - taxas
//  - Zerou : PM e custo voltam a zero
//  ate (yyyy-mm-dd) opcional: considera só ordens até essa data
//  ignorarOrdemId: usado ao editar uma ordem (posição "sem ela")
// ====================================================================
function calcularPosicoes(ate = null, ignorarOrdemId = null) {
    const pos = new Map();
    const pega = (cid, aid) => {
        const k = cid + '|' + aid;
        if (!pos.has(k)) pos.set(k, { carteira_id: cid, ativo_id: aid, qtd: 0, custo: 0, pm: 0, realizado: 0, proventos: 0, alerta: false });
        return pos.get(k);
    };
    for (const o of DB.ordens) {
        if (ate && o.data_ordem > ate) continue;
        if (o.id === ignorarOrdemId) continue;
        const p = pega(o.carteira_id, o.ativo_id);
        const q = Number(o.quantidade), preco = Number(o.preco), taxas = Number(o.taxas || 0);
        if (o.tipo === 'C') {
            p.custo += q * preco + taxas;
            p.qtd += q;
            p.pm = p.custo / p.qtd;
        } else {
            if (q > p.qtd + 1e-9) p.alerta = true;
            p.realizado += q * (preco - p.pm) - taxas;
            p.qtd -= q;
            p.custo = p.pm * p.qtd;
            if (p.qtd <= 1e-9) { p.qtd = 0; p.custo = 0; p.pm = 0; }
        }
    }
    for (const d of DB.dividendos) {
        if (ate && d.data_pagamento > ate) continue;
        pega(d.carteira_id, d.ativo_id).proventos += Number(d.valor_total);
    }
    return pos;
}

// ====================================================================
// FECHAMENTO DIÁRIO
//  Usa o horário da cotação (regularMarketTime): se o dia da cotação já
//  encerrou (dia anterior, ou hoje depois das 18:40), aquele preço é o
//  fechamento. Grava 1 linha por carteira/dia (upsert: pode regravar).
// ====================================================================
let salvandoFechamento = false;
async function salvarFechamentos() {
    if (salvandoFechamento) return;
    const agora = agoraSP();
    const fechados = {};   // ticker -> {data, preco}
    for (const [t, c] of Object.entries(COTACOES)) {
        const d = agoraSP(c.mercado ?? c.em).data;
        const encerrado = d < agora.data || (d === agora.data && agora.minutos >= FECHAMENTO_MIN);
        if (encerrado) fechados[t] = { data: d, preco: c.preco };
        else if (cotacaoDeOntem(t)) fechados[t] = { data: null, preco: c.preco };          // dado atrasado: o preço É o fechamento de ontem
        else if (c.anterior != null) fechados[t] = { data: null, preco: c.anterior };   // pregão aberto: vale o fechamento anterior
    }
    const datas = Object.values(fechados).map(f => f.data).filter(Boolean);
    let dataFech, soSeNaoExistir = false;
    if (datas.length) {
        dataFech = datas.sort().at(-1);
    } else if (Object.keys(fechados).length && agora.minutos >= INICIO_CONFIAVEL_MIN) {
        // (antes das 10:45 não grava: o dado atrasado pode estar entre ontem e hoje e o "fechamento anterior" seria o de anteontem)
        // site aberto pela 1ª vez com o pregão já rodando: grava o fechamento do dia útil anterior
        // (com o "fechamento anterior" da brapi), mas só se aquele dia ainda não tiver sido salvo
        dataFech = somaDias(agora.data, -1);
        while ([0, 6].includes(new Date(dataFech + 'T12:00:00Z').getUTCDay())) dataFech = somaDias(dataFech, -1);
        soSeNaoExistir = true;
    } else {
        return;
    }

    const posicoes = calcularPosicoes(dataFech);
    const linhas = [];
    for (const c of DB.carteiras) {
        let vm = 0, inv = 0, temOrdem = false;
        const precos = {};
        for (const p of posicoes.values()) {
            if (p.carteira_id !== c.id) continue;
            temOrdem = true;
            if (p.qtd <= 0) continue;
            const t = normTicker(ativoDe(p.ativo_id)?.ticker);
            const preco = fechados[t]?.preco ?? ultimoPrecoConhecido(t, dataFech) ?? p.pm;
            precos[t] = Number(preco.toFixed(4));
            vm += p.qtd * preco;
            inv += p.custo;
        }
        if (!temOrdem) continue;
        if (fechados[IBOV]) precos[IBOV] = Number(fechados[IBOV].preco.toFixed(2));   // guarda o Ibovespa do dia para comparar
        const linha = { carteira_id: c.id, data: dataFech, valor_mercado: Number(vm.toFixed(2)), valor_investido: Number(inv.toFixed(2)), precos };
        const existente = DB.fechamentos.find(f => f.carteira_id === c.id && f.data === dataFech);
        if (existente && soSeNaoExistir) continue;
        if (existente && Number(existente.valor_mercado) === linha.valor_mercado &&
            Number(existente.valor_investido) === linha.valor_investido &&
            JSON.stringify(existente.precos) === JSON.stringify(precos)) continue;   // nada mudou
        linhas.push({ ...linha, atualizado_em: new Date().toISOString() });
    }
    if (!linhas.length) return;

    salvandoFechamento = true;
    try {
        const { data, error } = await sb.from('fechamentos_carteira')
            .upsert(linhas, { onConflict: 'carteira_id,data' }).select();
        if (error) { console.error('Erro ao salvar fechamento:', error); return; }
        for (const f of data) {
            const i = DB.fechamentos.findIndex(x => x.carteira_id === f.carteira_id && x.data === f.data);
            if (i >= 0) DB.fechamentos[i] = f; else DB.fechamentos.push(f);
        }
        DB.fechamentos.sort((a, b) => a.data.localeCompare(b.data));
    } finally {
        salvandoFechamento = false;
    }
}

function ultimoPrecoConhecido(ticker, ateData) {
    for (let i = DB.fechamentos.length - 1; i >= 0; i--) {
        const f = DB.fechamentos[i];
        if (f.data <= ateData && f.precos && f.precos[ticker] != null) return Number(f.precos[ticker]);
    }
    return null;
}

// ====================================================================
// SÉRIE DIÁRIA (fechamentos salvos + ponto "Agora")
// ====================================================================
const GRAFICOS = {};
if (window.Chart) {
    lerCoresDoTema();
    Chart.defaults.font.family = "'IBM Plex Sans', system-ui, sans-serif";
}
$('mostrar-zeradas').addEventListener('change', () => renderVisao());
$('busca-posicao').addEventListener('input', () => renderVisao());

// Fluxo de caixa de um conjunto de carteiras entre (de, ate]:
//   aportes = dinheiro colocado em compras · resgates = dinheiro recebido em vendas
function fluxoEntre(cids, de, ate) {
    let aportes = 0, resgates = 0;
    for (const o of DB.ordens) {
        if (!cids.has(o.carteira_id)) continue;
        if ((de && o.data_ordem <= de) || o.data_ordem > ate) continue;
        const bruto = Number(o.quantidade) * Number(o.preco), tx = Number(o.taxas || 0);
        if (o.tipo === 'C') aportes += bruto + tx; else resgates += bruto - tx;
    }
    return { aportes, resgates };
}
function proventosEntre(cids, de, ate) {
    let s = 0;
    for (const d of DB.dividendos) {
        if (!cids.has(d.carteira_id)) continue;
        if ((de && d.data_pagamento <= de) || d.data_pagamento > ate) continue;
        s += Number(d.valor_total);
    }
    return s;
}

// Monta a série de pontos (fechamentos salvos + "Agora") para um conjunto de carteiras.
// O patrimônio de cada dia é recalculado com as ordens atuais e os preços gravados no fechamento.
function montarSerie(cids, datas, precosPorData, posPorData) {
    const pontos = [];
    let cota = 1, anterior = null;
    for (const d of datas) {
        const pos = posPorData.get(d);
        const precos = precosPorData.get(d);
        let V = 0, I = 0, temPosicao = false;
        for (const p of pos.values()) {
            if (!cids.has(p.carteira_id) || p.qtd <= 0) continue;
            temPosicao = true;
            const t = normTicker(ativoDe(p.ativo_id)?.ticker);
            V += p.qtd * (precos[t] ?? p.pm);
            I += p.custo;
        }
        const dataReal = d === 'AGORA' ? hojeSP() : d;
        const deData = anterior ? (anterior.data === 'AGORA' ? hojeSP() : anterior.data) : null;
        const { aportes, resgates } = fluxoEntre(cids, deData, dataReal);
        const F = aportes - resgates;
        const P = proventosEntre(cids, deData, dataReal);
        // Rentabilidade do período (método das cotas, como fundos):
        //   compras entram no início do período, vendas e proventos saem no fim
        //   r = (V + vendas + proventos) / (V_anterior + compras) - 1
        const Vant = anterior ? anterior.V : 0;
        const inicio = Vant + aportes;
        const r = inicio > 0.005 ? (V + resgates + P) / inicio - 1 : 0;
        if (anterior || temPosicao) cota *= 1 + r;
        const ponto = { data: d, V, I, F, P, r, cota, ativo: temPosicao || !!anterior };
        pontos.push(ponto);
        if (temPosicao || anterior) anterior = ponto;
    }
    return pontos;
}

// Junta o que a série precisa: datas com fechamento, preços de cada data, posições e início do período
function montarBase(cids) {
    const datas = [...new Set(DB.fechamentos.filter(f => cids.has(f.carteira_id)).map(f => f.data))].sort();

    // preços por data: une os preços gravados de todas as carteiras naquele dia (+ último conhecido)
    const precosPorData = new Map();
    const ultimo = {};
    const todasDatas = [...new Set(DB.fechamentos.map(f => f.data))].sort();
    for (const d of todasDatas) {
        for (const f of DB.fechamentos) if (f.data === d) Object.assign(ultimo, Object.fromEntries(Object.entries(f.precos || {}).map(([k, v]) => [k, Number(v)])));
        precosPorData.set(d, { ...ultimo });
    }

    // ponto "Agora" com a cotação atual
    const hoje = hojeSP();
    const ultimaData = datas.at(-1);
    const temCotacao = Object.keys(COTACOES).length > 0;
    if (temCotacao && ultimaData !== hoje) {
        const precosAgora = { ...(ultimaData ? precosPorData.get(ultimaData) : {}) };
        for (const [t, c] of Object.entries(COTACOES)) precosAgora[t] = c.preco;
        precosPorData.set('AGORA', precosAgora);
        datas.push('AGORA');
    }

    const posPorData = new Map();
    for (const d of datas) posPorData.set(d, calcularPosicoes(d === 'AGORA' ? null : d));

    // recorte do período
    let ini = 0;
    if (periodoDias > 0) {
        const corte = somaDias(hoje, -periodoDias);
        ini = datas.findIndex(d => d === 'AGORA' || d >= corte);
        if (ini < 0) ini = datas.length;
    }
    return { datas, precosPorData, posPorData, ini };
}

// Série + números do período para um conjunto de carteiras
function resumoPeriodo(cids, base = montarBase(cids)) {
    const serie = montarSerie(cids, base.datas, base.precosPorData, base.posPorData);
    const ini = base.ini;
    const vis = serie.slice(ini);
    // base da rentabilidade = cota no fechamento anterior ao período (ou 1 = preço pago)
    const cotaBase = ini > 0 ? serie[ini - 1].cota : 1;
    const ult = vis.at(-1);
    const penult = vis.length > 1 ? vis.at(-2) : (ini > 0 ? serie[ini - 1] : null);
    return {
        base, serie, ini, vis, cotaBase, ult,
        rent: ult && ult.ativo ? (ult.cota / cotaBase - 1) * 100 : null,
        varDia: ult && penult && penult.ativo ? ult.r * 100 : null,
        varDiaRs: ult && penult && penult.ativo ? ult.V + ult.P - penult.V - ult.F : null,
        provPeriodo: vis.reduce((s, p) => s + p.P, 0),
        inicio: vis.find(p => p.ativo)?.data,
        rotulos: vis.map(p => p.data === 'AGORA' ? 'Agora' : dataBR(p.data).slice(0, 5)),
        rotulosLongos: vis.map(p => p.data === 'AGORA' ? 'Agora (cotação atual)' : dataBR(p.data))
    };
}

// ---------- pequenos formatadores ----------
const sinalBrl = (v) => (v > 0.004 ? '+' : v < -0.004 ? '−' : '') + brl.format(Math.abs(v));
const seta = (v) => (v > 0 ? '▲ ' : v < 0 ? '▼ ' : '');
const brlCurto = (v) => Math.abs(v) >= 1000 ? 'R$ ' + num(v / 1000, Math.abs(v) >= 10000 ? 0 : 1) + ' mil' : brl.format(v);
const kpi = (rotulo, valor, sub, clsValor = '', clsSub = '') =>
    `<div class="kpi"><span class="rotulo">${rotulo}</span><span class="valor ${clsValor}">${valor}</span><span class="sub ${clsSub}">${sub}</span></div>`;
const valorDe = (p) => {
    const c = COTACOES[normTicker(ativoDe(p.ativo_id)?.ticker)];
    return { cot: c, valor: p.qtd * (c ? c.preco : p.pm) };
};

// ====================================================================
// DADOS DO DIA (a partir do fechamento anterior informado pela brapi)
//  resultado = (qtd de ontem − vendido hoje) × (preço − fech. anterior)
//            + vendido hoje × (preço de venda − fech. anterior)
//            + comprado hoje × (preço − preço de compra)
// ====================================================================
function dadosDoDia(cids) {
    const hoje = hojeSP(), ontem = somaDias(hoje, -1);
    const qOntem = new Map();
    for (const p of calcularPosicoes(ontem).values()) {
        if (cids.has(p.carteira_id) && p.qtd > 0) qOntem.set(p.ativo_id, (qOntem.get(p.ativo_id) || 0) + p.qtd);
    }
    const qAgora = new Map();
    for (const p of calcularPosicoes().values()) {
        if (cids.has(p.carteira_id) && p.qtd > 0) qAgora.set(p.ativo_id, (qAgora.get(p.ativo_id) || 0) + p.qtd);
    }
    const ids = new Set([...qOntem.keys(), ...qAgora.keys()]);
    const ordensHoje = DB.ordens.filter(o => o.data_ordem === hoje && cids.has(o.carteira_id));
    const linhas = [];
    let total = 0, base = 0, semDado = 0, deOntem = 0;
    for (const id of ids) {
        const a = ativoDe(id), t = normTicker(a?.ticker), c = COTACOES[t];
        const q0 = qOntem.get(id) || 0, q1 = qAgora.get(id) || 0;
        const compras = ordensHoje.filter(o => o.ativo_id === id && o.tipo === 'C');
        const vendas = ordensHoje.filter(o => o.ativo_id === id && o.tipo === 'V');
        const linha = { a, t, c, qtd: q1, qtdOntem: q0, resultado: null, pct: null, operou: compras.length + vendas.length > 0 };
        if (!c || c.anterior == null) { semDado++; linhas.push(linha); continue; }
        if (cotacaoDeOntem(t)) { deOntem++; linha.deOntem = true; linhas.push(linha); continue; }
        const vend = vendas.reduce((s, o) => s + Number(o.quantidade), 0);
        let r = Math.max(0, q0 - vend) * (c.preco - c.anterior);
        for (const o of vendas) r += Number(o.quantidade) * (Number(o.preco) - c.anterior) - Number(o.taxas || 0);
        for (const o of compras) r += Number(o.quantidade) * (c.preco - Number(o.preco)) - Number(o.taxas || 0);
        const b = q0 * c.anterior + compras.reduce((s, o) => s + Number(o.quantidade) * Number(o.preco), 0);
        linha.resultado = r; linha.pct = b > 0 ? r / b * 100 : null;
        total += r; base += b;
        linhas.push(linha);
    }
    linhas.sort((x, y) => (y.qtd * (y.c?.preco || 0)) - (x.qtd * (x.c?.preco || 0)));
    return { linhas, total, pct: base > 0 ? total / base * 100 : null, semDado, deOntem,
             altas: linhas.filter(l => l.resultado > 0).length, baixas: linhas.filter(l => l.resultado < 0).length };
}

// quadro do Ibovespa nos números do topo: pontos, variação do dia e a carteira contra o índice
function kpiIbov(D) {
    const c = COTACOES[IBOV];
    if (!c) return kpi('Ibovespa', '—', ibovIndisponivel ? 'indisponível na brapi' : 'carregando…');
    if (cotacaoDeOntem(IBOV)) return kpi('Ibovespa', '—', `${num(c.preco, 0)} pts · ainda o fechamento de ontem`);
    const carteiraOk = D.pct != null && !(D.deOntem && D.deOntem + D.semDado >= D.linhas.length);
    let sub = `${num(c.preco, 0)} pts`;
    if (carteiraOk) {
        const dif = D.pct - c.variacao;
        sub += ` · <span style="white-space:nowrap">carteira <span class="${classe(dif)}">${Math.abs(dif) < 0.005 ? 'empatada' : (dif > 0 ? '▲ ' : '▼ ') + num(Math.abs(dif)) + ' p.p.'}</span></span>`;
    }
    return `<div class="kpi" title="Ibovespa: ${num(c.preco, 0)} pts${c.anterior ? ' · fechamento anterior ' + num(c.anterior, 0) + ' pts' : ''}${carteiraOk ? ' · carteira hoje ' + pct(D.pct) + ' (p.p. = diferença em pontos percentuais entre a sua carteira e o índice)' : ''}">
        <span class="rotulo">Ibovespa</span>
        <span class="valor ${classe(c.variacao)}">${seta(c.variacao)}${pct(c.variacao)}</span>
        <span class="sub">${sub}</span></div>`;
}

function kpiHoje(D) {
    if (!D.linhas.length) return kpi('Hoje', '—', 'sem posições');
    if (D.deOntem && D.deOntem + D.semDado >= D.linhas.length) return kpi('Hoje', '—', 'pregão de hoje ainda não chegou (atraso da brapi)');
    const extra = D.deOntem ? ` · ${D.deOntem} ainda de ontem` : D.semDado ? ` · ${D.semDado} sem cotação` : '';
    return kpi('Hoje', D.pct != null ? pct(D.pct) : '—', `${seta(D.total)}${sinalBrl(D.total)} · ${D.altas}▲ ${D.baixas}▼${extra}`,
               classe(D.total), classe(D.total));
}

// ====================================================================
// TELA: VISÃO GERAL
// ====================================================================
function renderVisao() {
    if (abaAtual !== 'visao') return;
    const cids = cidsEscopo();
    const posicoes = [...calcularPosicoes().values()].filter(p => cids.has(p.carteira_id));

    let custo = 0, valor = 0, prov = 0, real = 0, parcial = false;
    for (const p of posicoes) {
        custo += p.custo; prov += p.proventos; real += p.realizado;
        if (p.qtd > 0) { const v = valorDe(p); valor += v.valor; if (!v.cot) parcial = true; }
    }
    const res = valor - custo, resPct = custo > 0 ? res / custo * 100 : 0;
    const R = resumoPeriodo(cids);
    const rotuloDia = R.ult?.data === 'AGORA' ? 'Hoje' : 'Último fechamento';
    const DIA = dadosDoDia(cids);
    renderQuadroDia(DIA, '-v');

    // ---------- números do topo (computador) ----------
    $('kpis').innerHTML =
        kpi('Patrimônio', brl.format(valor), `investido ${brl.format(custo)}${parcial ? ' · cotação parcial' : ''}`) +
        kpi('Resultado em aberto', sinalBrl(res), `${seta(res)}${pct(resPct)} sobre o custo`, classe(res), classe(res)) +
        kpiHoje(DIA) +
        kpiIbov(DIA) +
        kpi('Rentabilidade', R.rent != null ? pct(R.rent) : '—',
            R.inicio ? `desde ${dataBR(R.inicio === 'AGORA' ? hojeSP() : R.inicio)} · método de cotas` : 'sem fechamentos no período', classe(R.rent)) +
        kpi(periodoDias ? 'Proventos no período' : 'Proventos', brl.format(periodoDias ? R.provPeriodo : prov),
            `lucro realizado ${sinalBrl(real)}`);

    // ---------- topo do celular ----------
    $('m-hero').innerHTML = `
        <span class="rotulo">Patrimônio${horaCotacao ? ' · cotações ' + horaCotacao : ''}</span>
        <span class="grande">${brl.format(valor)}</span>
        <div class="chips">
            <span class="chip ${classe(res)}">${seta(res)}${sinalBrl(res)} (${pct(resPct)})</span>
            ${DIA.pct != null && !(DIA.deOntem && DIA.deOntem + DIA.semDado >= DIA.linhas.length) ? `<span class="chip ${classe(DIA.total)}">${seta(DIA.total)}hoje ${pct(DIA.pct)}</span>` : ''}
            ${R.rent != null ? `<span class="chip">rent. ${pct(R.rent)}</span>` : ''}
            ${COTACOES[IBOV] ? `<span class="chip">IBOV ${num(COTACOES[IBOV].preco, 0)} <span class="${classe(COTACOES[IBOV].variacao)}">${pct(COTACOES[IBOV].variacao)}</span></span>` : ''}
        </div>`;
    renderMercado();

    // ---------- gráfico patrimônio x investido ----------
    if (window.Chart) {
        desenhar('g-visao', {
            type: 'line',
            data: {
                labels: R.rotulos,
                datasets: [
                    { label: 'Patrimônio', data: R.vis.map(p => p.ativo ? +p.V.toFixed(2) : null), borderColor: TC.azul, backgroundColor: TC.azulA, fill: true, tension: .25, pointRadius: R.vis.length > 60 ? 0 : 2, borderWidth: 2.2 },
                    { label: 'Investido', data: R.vis.map(p => p.ativo ? +p.I.toFixed(2) : null), borderColor: TC.sutil, borderDash: [5, 4], fill: false, stepped: true, pointRadius: 0, borderWidth: 1.5 }
                ]
            },
            options: opcoesLinha(brlCurto, R.rotulosLongos, (v) => brl.format(v), false)
        });
    }

    // ---------- alocação ----------
    const grupos = new Map();
    for (const p of posicoes) {
        if (p.qtd <= 0) continue;
        const a = ativoDe(p.ativo_id);
        const chave = agruparAloc === 'tipo' ? TIPOS_ATIVO[a?.tipo] || 'Outro'
                    : agruparAloc === 'carteira' ? carteiraDe(p.carteira_id)?.nome : a?.ticker;
        const sub = agruparAloc === 'ativo' ? (a?.nome || '') : '';
        const g = grupos.get(chave) || { nome: chave, sub, valor: 0 };
        g.valor += valorDe(p).valor;
        grupos.set(chave, g);
    }
    const aloc = [...grupos.values()].sort((x, y) => y.valor - x.valor);
    const totAloc = aloc.reduce((s, g) => s + g.valor, 0) || 1;
    $('aloc-barra').innerHTML = aloc.map((g, i) =>
        `<div style="width:${(g.valor / totAloc * 100).toFixed(2)}%;background:${CORES[i % CORES.length]}" title="${esc(g.nome)}"></div>`).join('');
    $('aloc-barra').setAttribute('aria-label', aloc.map(g => `${g.nome} ${num(g.valor / totAloc * 100, 1)}%`).join(', ') || 'Sem posições');
    $('aloc-lista').innerHTML = aloc.map((g, i) => `
        <div class="aloc-item">
            <i style="background:${CORES[i % CORES.length]}"></i>
            <span class="nome"><strong>${esc(g.nome)}</strong>${g.sub ? ` <small>${esc(g.sub)}</small>` : ''}</span>
            <span class="mono">${brlCurto(g.valor)}</span>
            <span class="mono pct">${num(g.valor / totAloc * 100, 1)}%</span>
        </div>`).join('') || '<p class="sutil">Sem posições abertas.</p>';

    // ---------- tabela de posições agrupada por carteira ----------
    const zeradas = $('mostrar-zeradas').checked;
    const termo = $('busca-posicao').value.trim().toUpperCase();
    const cores = new Map(aloc.map((g, i) => [g.nome, CORES[i % CORES.length]]));
    let html = '';
    for (const c of DB.carteiras.filter(c => cids.has(c.id))) {
        const daCarteira = posicoes.filter(p => p.carteira_id === c.id);
        const totCart = daCarteira.filter(p => p.qtd > 0).reduce((s, p) => s + valorDe(p).valor, 0);
        const linhas = daCarteira
            .filter(p => zeradas || p.qtd > 0)
            .filter(p => { const a = ativoDe(p.ativo_id); return !termo || a?.ticker.includes(termo) || (a?.nome || '').toUpperCase().includes(termo); })
            .sort((x, y) => valorDe(y).valor - valorDe(x).valor);
        if (!linhas.length) continue;

        let cVal = 0, cCusto = 0, cProv = 0, cReal = 0;
        const corpo = linhas.map(p => {
            const a = ativoDe(p.ativo_id);
            const { cot, valor: v } = valorDe(p);
            const r = p.qtd > 0 ? v - p.custo : null;
            const rp = r != null && p.custo > 0 ? r / p.custo * 100 : null;
            const part = p.qtd > 0 && totCart ? v / totCart * 100 : 0;
            if (p.qtd > 0) { cVal += v; cCusto += p.custo; }
            cProv += p.proventos; cReal += p.realizado;
            const cor = agruparAloc === 'ativo' ? (cores.get(a?.ticker) || TC.azul) : TC.azul;
            const alerta = p.alerta ? ' <span class="prejuizo" title="Existe venda maior que a posição — confira as ordens">(!)</span>' : '';
            return `<tr class="${p.qtd === 0 ? 'zerada' : ''}">
                <td><strong><a href="#" class="link-ativo" data-ver-ativo="${esc(a?.ticker)}">${esc(a?.ticker)}</a></strong><span class="ativo-nome">${esc(a?.nome || '')}</span>${alerta}</td>
                <td class="num">${qtdFmt(p.qtd)}</td>
                <td class="num">${p.qtd ? num(p.pm) : '—'}</td>
                <td class="num">${cot ? num(cot.preco) : '—'}</td>
                <td class="num ${cot ? classe(cot.variacao) : ''}">${cot ? pct(cot.variacao) : '—'}</td>
                <td class="num">${p.qtd ? num(v) : '—'}</td>
                <td class="num ${classe(r)}">${r != null ? (r > 0 ? '+' : r < 0 ? '−' : '') + num(Math.abs(r)) : '—'}</td>
                <td class="num ${classe(rp)}">${rp != null ? pct(rp) : '—'}</td>
                <td class="num">${p.qtd ? num(part, 1) + '%' : '—'}${p.qtd ? `<div class="barra-pct"><div style="width:${part.toFixed(1)}%;background:${cor}"></div></div>` : ''}</td>
                <td class="num">${p.proventos ? num(p.proventos) : '—'}</td>
                <td class="num ${classe(p.realizado)}">${p.realizado ? (p.realizado > 0 ? '+' : '−') + num(Math.abs(p.realizado)) : '—'}</td>
            </tr>`;
        }).join('');
        const cRes = cVal - cCusto, cRp = cCusto > 0 ? cRes / cCusto * 100 : 0;
        html += `<tr class="grupo">
                <td colspan="5">${esc(c.nome)}</td>
                <td class="num">${num(cVal)}</td>
                <td class="num ${classe(cRes)}">${(cRes > 0 ? '+' : cRes < 0 ? '−' : '') + num(Math.abs(cRes))}</td>
                <td class="num ${classe(cRp)}">${pct(cRp)}</td>
                <td></td>
                <td class="num">${cProv ? num(cProv) : '—'}</td>
                <td class="num ${classe(cReal)}">${cReal ? (cReal > 0 ? '+' : '−') + num(Math.abs(cReal)) : '—'}</td>
            </tr>` + corpo;
    }
    $('tb-posicao').innerHTML = html ||
        `<tr><td colspan="11" class="vazio">${termo ? 'Nenhum ativo encontrado.' : 'Nenhuma posição. Cadastre uma carteira, um ativo e lance uma ordem de compra.'}</td></tr>`;

    // ---------- celular: carteiras ----------
    const cartsCel = DB.carteiras.map(c => {
        const ps = [...calcularPosicoes().values()].filter(p => p.carteira_id === c.id && p.qtd > 0);
        const v = ps.reduce((s, p) => s + valorDe(p).valor, 0), k = ps.reduce((s, p) => s + p.custo, 0);
        return { c, ps, v, rp: k > 0 ? (v / k - 1) * 100 : null };
    }).filter(x => x.ps.length).sort((a, b) => b.v - a.v);
    $('m-carteiras').innerHTML = !cartsCel.length ? '' :
        '<span class="m-titulo">Carteiras · toque para filtrar</span>' + cartsCel.map(x => `
        <button type="button" class="m-card ${filtroCarteira === x.c.id ? 'ativo' : ''}" data-carteira-filtro="${filtroCarteira === x.c.id ? '' : x.c.id}">
            <span class="esq"><strong>${esc(x.c.nome)}</strong><small>${x.ps.map(p => esc(ativoDe(p.ativo_id)?.ticker)).join(' · ')}</small></span>
            <span class="dir"><span>${brl.format(x.v)}</span><small class="${classe(x.rp)}">${x.rp != null ? pct(x.rp) : ''}</small></span>
        </button>`).join('');

    // ---------- celular: maiores posições (soma o mesmo ativo de várias carteiras) ----------
    const porAtivo = new Map();
    for (const p of posicoes) {
        if (p.qtd <= 0) continue;
        const g = porAtivo.get(p.ativo_id) || { a: ativoDe(p.ativo_id), qtd: 0, v: 0, k: 0 };
        g.qtd += p.qtd; g.v += valorDe(p).valor; g.k += p.custo;
        porAtivo.set(p.ativo_id, g);
    }
    const maiores = [...porAtivo.values()].sort((x, y) => y.v - x.v).slice(0, 6);
    $('m-posicoes').innerHTML = !maiores.length ? '' :
        '<span class="m-titulo">Maiores posições</span><div class="painel" style="padding:4px 14px">' + maiores.map(g => {
            const rp = g.k > 0 ? (g.v / g.k - 1) * 100 : null;
            return `<div class="m-linha">
                <span><strong><a href="#" class="link-ativo" data-ver-ativo="${esc(g.a?.ticker)}">${esc(g.a?.ticker)}</a></strong><span class="qtd">${qtdFmt(g.qtd)}</span></span>
                <span class="dir">${brlCurto(g.v)} <span class="${classe(rp)}">${rp != null ? pct(rp) : ''}</span></span>
            </div>`;
        }).join('') + '</div>';
}

// ====================================================================
// TELA: EVOLUÇÃO
// ====================================================================
function renderEvolucao() {
    if (abaAtual !== 'evolucao') return;
    if (!window.Chart) { aviso('Biblioteca de gráficos não carregou (verifique a internet).'); return; }
    const cids = cidsEscopo();
    const base = montarBase(cids);
    const R = resumoPeriodo(cids, base);
    const ult = R.ult;
    const DIA = dadosDoDia(cids);
    renderQuadroDia(DIA);

    $('resumo-evolucao').innerHTML = !ult
        ? kpi('Sem dados', '—', 'Os fechamentos são gravados automaticamente a cada dia de pregão.')
        : kpi('Patrimônio', brl.format(ult.V), `investido ${brl.format(ult.I)}`) +
          kpi('Resultado em aberto', sinalBrl(ult.V - ult.I), ult.I > 0 ? `${seta(ult.V - ult.I)}${pct((ult.V / ult.I - 1) * 100)} sobre o custo` : '', classe(ult.V - ult.I), classe(ult.V - ult.I)) +
          kpiHoje(DIA) +
          kpi('Rentabilidade no período', R.rent != null ? pct(R.rent) : '—',
              R.inicio ? `desde ${dataBR(R.inicio === 'AGORA' ? hojeSP() : R.inicio)}` : '', classe(R.rent)) +
          kpi('Proventos no período', brl.format(R.provPeriodo), `${R.vis.length} fechamento(s) no período`);

    renderTabelaAtivos(cidsTabelaAtivos(cids), R);
    desenharRodapeCarteira(cids);
    renderMensal(cids, base);

    // ---------- rentabilidade acumulada por carteira ----------
    const carts = DB.carteiras.filter(c => cids.has(c.id));
    const datasets = [];
    const linha = (r, label, cor, tracejado) => datasets.push({
        label, borderColor: cor, backgroundColor: cor, tension: .25, borderWidth: tracejado ? 2.5 : 2,
        pointRadius: R.vis.length > 60 ? 0 : 2, borderDash: tracejado ? [6, 4] : [],
        data: r.vis.map(p => p.ativo ? +((p.cota / r.cotaBase - 1) * 100).toFixed(2) : null)
    });
    carts.forEach((c, i) => linha(resumoPeriodo(new Set([c.id]), base), c.nome, CORES[i % CORES.length], false));
    if (carts.length > 1) linha(R, 'Total', TC.texto, true);

    // Ibovespa no mesmo período (fechamentos guardados + agora), para comparar
    const datasVis = base.datas.slice(R.ini);
    const ibov = datasVis.map(d => base.precosPorData.get(d)?.[IBOV] ?? null);
    const ibovBase = (R.ini > 0 ? base.precosPorData.get(base.datas[R.ini - 1])?.[IBOV] : null) ?? ibov.find(v => v != null);
    if (ibovBase && ibov.filter(v => v != null).length >= 2) {
        datasets.push({
            label: 'Ibovespa', borderColor: TC.amarelo, backgroundColor: TC.amarelo, borderDash: [2, 3], borderWidth: 2,
            tension: .25, pointRadius: 0,
            data: ibov.map(v => v != null ? +((v / ibovBase - 1) * 100).toFixed(2) : null)
        });
    }
    desenhar('g-rentabilidade', {
        type: 'line',
        data: { labels: R.rotulos, datasets },
        options: opcoesLinha(v => num(v, 1) + '%', R.rotulosLongos, v => num(v) + '%', true)
    });

    // ---------- resultado em aberto por ativo ----------
    const porAtivo = new Map();
    for (const p of calcularPosicoes().values()) {
        if (!cids.has(p.carteira_id) || p.qtd <= 0) continue;
        const t = ativoDe(p.ativo_id)?.ticker;
        porAtivo.set(t, (porAtivo.get(t) || 0) + valorDe(p).valor - p.custo);
    }
    const resAtivos = [...porAtivo.entries()].sort((a, b) => b[1] - a[1]);
    desenhar('g-resultado', {
        type: 'bar',
        data: {
            labels: resAtivos.map(x => x[0]),
            datasets: [{ data: resAtivos.map(x => +x[1].toFixed(2)), backgroundColor: resAtivos.map(x => x[1] >= 0 ? TC.alta : TC.baixa), borderRadius: 4 }]
        },
        options: {
            indexAxis: 'y', responsive: true, maintainAspectRatio: false,
            plugins: { legend: { display: false }, tooltip: { callbacks: { label: (c) => sinalBrl(c.raw) } } },
            scales: { x: { ticks: { callback: brlCurto } }, y: { grid: { display: false } } }
        }
    });

    // ---------- proventos por mês ----------
    const hoje = hojeSP();
    const [ano, mes] = hoje.split('-').map(Number);
    const meses = [];
    for (let i = 11; i >= 0; i--) meses.push(new Date(Date.UTC(ano, mes - 1 - i, 1)).toISOString().slice(0, 7));
    const porMes = Object.fromEntries(meses.map(m => [m, 0]));
    for (const d of DB.dividendos) {
        if (!cids.has(d.carteira_id)) continue;
        const m = d.data_pagamento.slice(0, 7);
        if (m in porMes) porMes[m] += Number(d.valor_total);
    }
    desenhar('g-proventos', {
        type: 'bar',
        data: {
            labels: meses.map(m => m.slice(5) + '/' + m.slice(2, 4)),
            datasets: [{ data: meses.map(m => +porMes[m].toFixed(2)), backgroundColor: TC.alta, borderRadius: 4 }]
        },
        options: {
            responsive: true, maintainAspectRatio: false,
            plugins: { legend: { display: false }, tooltip: { callbacks: { label: (c) => brl.format(c.raw) } } },
            scales: { x: { grid: { display: false } }, y: { ticks: { callback: brlCurto } } }
        }
    });
}

// ---------- quadro "Hoje" da Evolução ----------
function faixaDia(c) {
    // barra mínima–máxima do dia com a abertura (traço) e a cotação atual (ponto)
    if (!c || c.minima == null || c.maxima == null || c.maxima <= c.minima) return '';
    const p = (v) => Math.max(0, Math.min(100, (v - c.minima) / (c.maxima - c.minima) * 100)).toFixed(1);
    return `<span class="faixa-dia" title="mín ${num(c.minima)} · máx ${num(c.maxima)}${c.abertura != null ? ' · abertura ' + num(c.abertura) : ''}">
        ${c.abertura != null ? `<b style="left:${p(c.abertura)}%"></b>` : ''}<i class="${classe(c.preco - (c.anterior ?? c.preco))}" style="left:${p(c.preco)}%"></i></span>`;
}

function renderQuadroDia(D, suf = '') {
    const $$ = (id) => $(id + suf);
    const n = (v) => v == null ? '—' : num(v);
    const sinalN = (v) => v == null ? '—' : (v > 0.004 ? '+' : v < -0.004 ? '−' : '') + num(Math.abs(v));
    const cel = (l) => {
        if (l.deOntem) return '<span class="tag-ontem">ainda de ontem</span>';
        return l.c?.variacao != null ? `${seta(l.c.variacao)}${pct(l.c.variacao)}` : '—';
    };
    $$('tb-dia').innerHTML = D.linhas.map(l => `<tr>
        <td><strong><a href="#" class="link-ativo" data-ver-ativo="${esc(l.t)}">${esc(l.t)}</a></strong>${l.operou ? ' <span class="tag-operou" title="Teve compra ou venda hoje">operou hoje</span>' : ''}</td>
        <td class="num">${qtdFmt(l.qtd)}</td>
        <td class="num">${n(l.c?.anterior)}</td>
        <td class="num">${n(l.c?.abertura)}</td>
        <td class="num">${n(l.c?.minima)}</td>
        <td class="num">${n(l.c?.maxima)}</td>
        <td>${faixaDia(l.c)}</td>
        <td class="num">${n(l.c?.preco)}</td>
        <td class="num ${l.deOntem ? '' : classe(l.c?.variacao)}">${cel(l)}</td>
        <td class="num ${l.deOntem ? '' : classe(l.c && l.c.anterior != null ? l.c.preco - l.c.anterior : null)}">${l.deOntem || !l.c || l.c.anterior == null ? '—' : sinalN(l.c.preco - l.c.anterior)}</td>
        <td class="num ${classe(l.resultado)}">${l.resultado != null ? sinalBrl(l.resultado) : '—'}</td>
    </tr>`).join('') || '<tr><td colspan="11" class="vazio">Nenhuma posição nas carteiras selecionadas.</td></tr>';
    $$('tf-dia').innerHTML = D.linhas.length ? `<tr>
        <td colspan="10">Resultado do dia${D.pct != null ? ` <span class="sutil">(${pct(D.pct)} sobre o valor de ontem)</span>` : ''}</td>
        <td class="num ${classe(D.total)}">${sinalBrl(D.total)}</td></tr>` : '';

    $$('m-dia').innerHTML = D.linhas.map(l => `
        <div class="m-linha">
            <span><strong><a href="#" class="link-ativo" data-ver-ativo="${esc(l.t)}">${esc(l.t)}</a></strong>
                <small class="sutil m-dia-det">${l.c ? `ant. ${n(l.c.anterior)} → ${n(l.c.preco)}` : 'sem cotação'}</small></span>
            <span class="dir"><span class="${l.deOntem ? '' : classe(l.c?.variacao)}">${cel(l)}</span>
                <small class="${classe(l.resultado)}">${l.resultado != null ? sinalBrl(l.resultado) : ''}</small></span>
        </div>`).join('') +
        (D.linhas.length ? `<div class="m-linha m-dia-total"><strong>Resultado do dia</strong><span class="dir ${classe(D.total)}">${sinalBrl(D.total)}${D.pct != null ? ' · ' + pct(D.pct) : ''}</span></div>` : '');

    const c0 = D.linhas.map(l => l.c?.mercado || l.c?.em).filter(Boolean);
    $$('dia-info').textContent = c0.length ? `cotações buscadas ${quandoSP(Math.min(...D.linhas.map(l => l.c?.em).filter(Boolean)))} · ${[...new Set(D.linhas.map(l => l.c?.fonte).filter(Boolean))].map(f => f === 'planilha' ? 'planilha Google' : 'brapi').join(' + ') || 'brapi'} · atraso de ~20–30 min` : '';
}


// ====================================================================
// EVOLUÇÃO MENSAL
//  Usa todos os fechamentos gravados (+ "Agora"), sem o filtro de período:
//   rent. do mês  = cota no fim do mês / cota no fim do mês anterior − 1 (método de cotas)
//   resultado R$  = patrimônio fim − patrimônio início − compras + vendas + proventos
//   Ibovespa      = índice no último fechamento do mês / último do mês anterior − 1
// ====================================================================
const NOMES_MES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
const rotMes = (m) => `${NOMES_MES[Number(m.slice(5, 7)) - 1]}/${m.slice(2, 4)}`;

function calcularMeses(cids, base) {
    const serie = montarSerie(cids, base.datas, base.precosPorData, base.posPorData);
    const dataReal = (d) => d === 'AGORA' ? hojeSP() : d;
    const fimDoMes = new Map();   // yyyy-mm -> índice do último ponto do mês
    serie.forEach((p, i) => { if (p.ativo) fimDoMes.set(dataReal(p.data).slice(0, 7), i); });
    const meses = [];
    let ant = null;
    for (const [mes, i] of fimDoMes) {
        const p = serie[i], dFim = dataReal(p.data), dIni = ant ? dataReal(ant.p.data) : null;
        const { aportes, resgates } = fluxoEntre(cids, dIni, dFim);
        const prov = proventosEntre(cids, dIni, dFim);
        const vIni = ant ? ant.p.V : 0;
        const ibF = base.precosPorData.get(p.data)?.[IBOV], ibI = ant ? base.precosPorData.get(ant.p.data)?.[IBOV] : null;
        meses.push({
            mes, ultimo: p.data === 'AGORA', vIni, vFim: p.V, investido: p.I, aportes, resgates, prov,
            resultado: p.V - vIni - aportes + resgates + prov,
            rent: (p.cota / (ant ? ant.p.cota : 1) - 1) * 100,
            acum: (p.cota - 1) * 100,
            ibov: ibF && ibI ? (ibF / ibI - 1) * 100 : null
        });
        ant = { p };
    }
    // Ibovespa acumulado (desde o primeiro mês com índice)
    let fat = 1, tem = false;
    for (const m of meses) { if (m.ibov != null) { fat *= 1 + m.ibov / 100; tem = true; } m.ibovAcum = tem ? (fat - 1) * 100 : null; }
    return meses;
}

function renderMensal(cids, base) {
    const todos = calcularMeses(cids, base);
    const celular = window.matchMedia('(max-width: 760px)').matches;
    const meses = todos.slice(-(celular ? 12 : 24));
    const rot = meses.map(m => rotMes(m.mes) + (m.ultimo ? '*' : ''));

    // ---------- rentabilidade por mês ----------
    desenhar('g-mensal-rent', {
        type: 'bar',
        data: { labels: rot, datasets: [
            { type: 'line', label: 'Acumulado', data: meses.map(m => +m.acum.toFixed(2)), borderColor: TC.azul, backgroundColor: TC.azul,
              borderWidth: 2, cubicInterpolationMode: 'monotone', pointRadius: 3, yAxisID: 'y', order: 0 },
            { label: 'Carteira', data: meses.map(m => +m.rent.toFixed(2)), backgroundColor: meses.map(m => m.rent >= 0 ? TC.alta : TC.baixa),
              borderRadius: 4, maxBarThickness: 38, order: 1 },
            { label: 'Ibovespa', data: meses.map(m => m.ibov != null ? +m.ibov.toFixed(2) : null), backgroundColor: hexParaRgba(TC.amarelo, .75),
              borderRadius: 4, maxBarThickness: 22, order: 2 }
        ] },
        options: {
            responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
            plugins: { legend: { display: false }, tooltip: { backgroundColor: TC.topo, borderColor: TC.bordaForte, borderWidth: 1, titleColor: TC.texto, bodyColor: TC.texto,
                callbacks: { title: (it) => { const m = meses[it[0].dataIndex]; return rotMes(m.mes) + (m.ultimo ? ' (até agora)' : ''); },
                             label: (c) => c.raw == null ? null : ` ${c.dataset.label}: ${pct(c.raw)}` } } },
            scales: { x: { grid: { display: false } },
                      y: { ticks: { callback: v => num(v, 0) + '%' }, grid: { color: (c) => c.tick?.value === 0 ? TC.bordaForte : TC.linha } } }
        }
    });
    const pos = meses.filter(m => m.rent > 0).length, neg = meses.filter(m => m.rent < 0).length;
    const melhor = meses.reduce((x, m) => !x || m.rent > x.rent ? m : x, null), pior = meses.reduce((x, m) => !x || m.rent < x.rent ? m : x, null);
    const venceu = meses.filter(m => m.ibov != null && m.rent > m.ibov).length, comIb = meses.filter(m => m.ibov != null).length;
    $('mensal-nota').innerHTML = !meses.length ? 'Ainda não há fechamentos gravados.' :
        `${meses.length} ${meses.length > 1 ? 'meses' : 'mês'}: ${pos} positivo(s), ${neg} negativo(s)` +
        (melhor ? ` · melhor <span class="lucro">${rotMes(melhor.mes)} ${pct(melhor.rent)}</span>` : '') +
        (pior && pior !== melhor ? ` · pior <span class="${classe(pior.rent)}">${rotMes(pior.mes)} ${pct(pior.rent)}</span>` : '') +
        (comIb ? ` · bateu o Ibovespa em ${venceu} de ${comIb}` : '') +
        (meses.some(m => m.ultimo) ? ' · * mês atual, até agora' : '') +
        '. Os meses começam a contar a partir dos fechamentos gravados pelo portal.';

    // ---------- patrimônio no fim do mês ----------
    desenhar('g-mensal-pat', {
        type: 'bar',
        data: { labels: rot, datasets: [
            { type: 'line', label: 'Investido', data: meses.map(m => +m.investido.toFixed(2)), borderColor: TC.sutil, borderDash: [5, 4],
              borderWidth: 1.5, stepped: 'middle', pointRadius: 0, order: 0 },
            { label: 'Patrimônio', data: meses.map(m => +m.vFim.toFixed(2)), backgroundColor: hexParaRgba(TC.azul, .8), borderRadius: 4, maxBarThickness: 40, order: 1 },
            { label: 'Compras − vendas', data: meses.map(m => +(m.aportes - m.resgates).toFixed(2)), backgroundColor: hexParaRgba(TC.alta, .55), borderRadius: 4, maxBarThickness: 18, order: 2 }
        ] },
        options: {
            responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
            plugins: { legend: { position: 'bottom', labels: { color: TC.sutil2, boxWidth: 12, boxHeight: 8 } },
                       tooltip: { backgroundColor: TC.topo, borderColor: TC.bordaForte, borderWidth: 1, titleColor: TC.texto, bodyColor: TC.texto,
                                  callbacks: { label: (c) => ` ${c.dataset.label}: ${brl.format(c.raw)}` } } },
            scales: { x: { grid: { display: false } }, y: { ticks: { callback: brlCurto } } }
        }
    });

    // ---------- resultado em R$ ----------
    desenhar('g-mensal-res', {
        type: 'bar',
        data: { labels: rot, datasets: [
            { label: 'Resultado', data: meses.map(m => +m.resultado.toFixed(2)), backgroundColor: meses.map(m => m.resultado >= 0 ? TC.alta : TC.baixa), borderRadius: 4, maxBarThickness: 40 },
            { label: 'Proventos', data: meses.map(m => +m.prov.toFixed(2)), backgroundColor: hexParaRgba(TC.roxo, .8), borderRadius: 4, maxBarThickness: 16 }
        ] },
        options: {
            responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
            plugins: { legend: { position: 'bottom', labels: { color: TC.sutil2, boxWidth: 12, boxHeight: 8 } },
                       tooltip: { backgroundColor: TC.topo, borderColor: TC.bordaForte, borderWidth: 1, titleColor: TC.texto, bodyColor: TC.texto,
                                  callbacks: { label: (c) => ` ${c.dataset.label}: ${sinalBrl(c.raw)}` } } },
            scales: { x: { grid: { display: false } }, y: { ticks: { callback: brlCurto }, grid: { color: (c) => c.tick?.value === 0 ? TC.bordaForte : TC.linha } } }
        }
    });

    // ---------- tabela ----------
    const sn = (v) => (v > 0.004 ? '+' : v < -0.004 ? '−' : '') + num(Math.abs(v));
    $('tb-mensal').innerHTML = [...todos].reverse().map(m => `<tr>
        <td><strong>${rotMes(m.mes)}</strong>${m.ultimo ? '<span class="sutil">*</span><span class="sutil so-larga"> (até agora)</span>' : ''}</td>
        <td class="num col-opc">${num(m.vIni)}</td>
        <td class="num col-opc">${m.aportes ? num(m.aportes) : '—'}</td>
        <td class="num col-opc">${m.resgates ? num(m.resgates) : '—'}</td>
        <td class="num col-opc">${m.prov ? num(m.prov) : '—'}</td>
        <td class="num col-opc">${num(m.vFim)}</td>
        <td class="num ${classe(m.resultado)}">${sn(m.resultado)}</td>
        <td class="num ${classe(m.rent)}">${pct(m.rent)}</td>
        <td class="num ${classe(m.ibov)}">${m.ibov != null ? pct(m.ibov) : '—'}</td>
        <td class="num col-opc ${classe(m.acum)}">${pct(m.acum)}</td>
    </tr>`).join('') || '<tr><td colspan="10" class="vazio">Ainda não há fechamentos gravados.</td></tr>';
    const tRes = todos.reduce((s, m) => s + m.resultado, 0), tProv = todos.reduce((s, m) => s + m.prov, 0);
    const ult = todos[todos.length - 1];
    $('tf-mensal').innerHTML = todos.length ? `<tr>
        <td>Total</td><td class="col-opc"></td>
        <td class="num col-opc">${num(todos.reduce((s, m) => s + m.aportes, 0))}</td>
        <td class="num col-opc">${num(todos.reduce((s, m) => s + m.resgates, 0))}</td>
        <td class="num col-opc">${num(tProv)}</td><td class="num col-opc">${num(ult.vFim)}</td>
        <td class="num ${classe(tRes)}">${sn(tRes)}</td>
        <td class="num ${classe(ult.acum)}">${pct(ult.acum)}</td>
        <td class="num ${classe(ult.ibovAcum)}">${ult.ibovAcum != null ? pct(ult.ibovAcum) : '—'}</td><td class="col-opc"></td>
    </tr>` : '';

    // ---------- mapa de calor: variação do preço de cada ativo em cada mês ----------
    const mesesMapa = todos.slice(-(celular ? 4 : 12));
    const dataReal = (d) => d === 'AGORA' ? hojeSP() : d;
    const fimMes = new Map();
    for (const d of base.datas) fimMes.set(dataReal(d).slice(0, 7), d);
    const chaves = [...fimMes.keys()];
    const ativosMapa = new Set();
    for (const d of base.datas) for (const p of base.posPorData.get(d).values()) if (cids.has(p.carteira_id) && p.qtd > 0) ativosMapa.add(normTicker(ativoDe(p.ativo_id)?.ticker));
    const lista = [...ativosMapa].filter(Boolean).sort();
    const linhasMapa = lista.map(t => {
        const cels = mesesMapa.map(m => {
            const k = chaves.indexOf(m.mes);
            const pf = base.precosPorData.get(fimMes.get(m.mes))?.[t];
            const pi = k > 0 ? base.precosPorData.get(fimMes.get(chaves[k - 1]))?.[t] : null;
            return pf != null && pi != null ? (pf / pi - 1) * 100 : null;
        });
        return { t, cels };
    });
    const maxAbs = Math.max(5, ...linhasMapa.flatMap(l => l.cels.filter(v => v != null).map(Math.abs)));
    const celula = (v) => {
        if (v == null) return '<td class="num mc-vazio">—</td>';
        const forca = Math.min(1, Math.abs(v) / maxAbs);
        const fundo = hexParaRgba(v >= 0 ? TC.alta : TC.baixa, (0.12 + forca * 0.6).toFixed(2));
        return `<td class="num mc" style="background:${fundo}" title="${pct(v)}">${pct(v)}</td>`;
    };
    $('mapa-calor').innerHTML = !linhasMapa.length || !mesesMapa.length ? '<tbody><tr><td class="vazio">Sem dados ainda.</td></tr></tbody>' :
        `<thead><tr><th>Ativo</th>${mesesMapa.map(m => `<th class="num">${rotMes(m.mes)}${m.ultimo ? '*' : ''}</th>`).join('')}</tr></thead>
         <tbody>${linhasMapa.map(l => `<tr><td><strong><a href="#" class="link-ativo" data-ver-ativo="${esc(l.t)}">${esc(l.t)}</a></strong></td>${l.cels.map(celula).join('')}</tr>`).join('')}
         <tr class="mc-carteira"><td><strong>Carteira</strong></td>${mesesMapa.map(m => celula(m.rent)).join('')}</tr>
         <tr class="mc-carteira"><td><strong>Ibovespa</strong></td>${mesesMapa.map(m => celula(m.ibov)).join('')}</tr></tbody>`;
}

// ---------- filtro de carteira no rodapé da tabela de ativos ----------
// null = segue o filtro do topo; '' = todas; id = só aquela carteira
let filtroTabAtivos = null;
function cidsTabelaAtivos(cidsTopo) {
    if (filtroTabAtivos === null) return cidsTopo;
    return new Set(filtroTabAtivos ? [filtroTabAtivos] : DB.carteiras.map(c => c.id));
}
function desenharRodapeCarteira(cidsTopo) {
    if (filtroTabAtivos && !DB.carteiras.some(c => c.id === filtroTabAtivos)) filtroTabAtivos = null;
    const efetivo = filtroTabAtivos !== null ? filtroTabAtivos : (cidsTopo.size === 1 && DB.carteiras.length > 1 ? [...cidsTopo][0] : '');
    const op = [{ id: '', nome: 'Todas' }, ...DB.carteiras];
    const html = op.map(c => `<button type="button" data-cart-ativos="${c.id}" class="${c.id === efetivo ? 'ativo' : ''}" aria-pressed="${c.id === efetivo}">${esc(c.nome)}</button>`).join('');
    document.querySelectorAll('.seg-cart-ativos').forEach(el => el.innerHTML = html);
}
document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-cart-ativos]');
    if (b) { filtroTabAtivos = b.dataset.cartAtivos; renderEvolucao(); return; }
    if (e.target.closest('[data-carteira-filtro]')) filtroTabAtivos = null;   // trocou o filtro do topo: a tabela volta a seguir o topo
}, true);

// ====================================================================
// EVOLUÇÃO: tabela de ativos (soma o mesmo ativo das carteiras filtradas)
// ====================================================================
let ordemAtivos = { campo: 'valor', desc: true };

// Minigráfico: preço de fechamento de cada dia salvo no período (+ cotação atual) contra a linha do preço médio
function sparkline(precos, pm, W = 150, H = 34) {
    if (precos.length < 2) return '<span class="sutil">—</span>';
    const P = 3;
    const min = Math.min(pm, ...precos), max = Math.max(pm, ...precos);
    const amp = max - min || 1;
    const x = (i) => P + i * (W - 2 * P) / (precos.length - 1);
    const y = (v) => H - P - (v - min) / amp * (H - 2 * P);
    const pontos = precos.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
    const ult = precos.at(-1);
    const cor = ult >= pm ? TC.alta : TC.baixa;
    const desc = `Preço foi de ${num(precos[0])} para ${num(ult)}; preço médio ${num(pm)}`;
    return `<svg class="spark" viewBox="0 0 ${W} ${H}" role="img" aria-label="${desc}">
        <line x1="${P}" x2="${W - P}" y1="${y(pm).toFixed(1)}" y2="${y(pm).toFixed(1)}" stroke="${TC.sutil}" stroke-width="1" stroke-dasharray="3 3"></line>
        <polyline points="${pontos}" fill="none" stroke="${cor}" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"></polyline>
        <circle cx="${x(precos.length - 1).toFixed(1)}" cy="${y(ult).toFixed(1)}" r="2.6" fill="${cor}"></circle>
    </svg>`;
}

function renderTabelaAtivos(cids, R) {
    // consolida por ativo
    const mapa = new Map();
    for (const p of calcularPosicoes().values()) {
        if (!cids.has(p.carteira_id) || p.qtd <= 0) continue;
        const a = ativoDe(p.ativo_id);
        const g = mapa.get(p.ativo_id) || { a, ticker: a?.ticker || '', qtd: 0, custo: 0 };
        g.qtd += p.qtd; g.custo += p.custo;
        mapa.set(p.ativo_id, g);
    }
    const datasVis = R.base.datas.slice(R.ini);
    const linhas = [...mapa.values()].map(g => {
        const cot = COTACOES[normTicker(g.ticker)];
        const pm = g.custo / g.qtd;
        const cotacao = cot ? cot.preco : null;
        const valor = g.qtd * (cotacao ?? pm);
        const rend = valor - g.custo;
        const precos = datasVis.map(d => R.base.precosPorData.get(d)?.[normTicker(g.ticker)]).filter(v => v != null);
        return { ...g, pm, cotacao, dia: cot ? cot.variacao : null, valor, rend, rendPct: g.custo > 0 ? rend / g.custo * 100 : 0, precos };
    });

    const { campo, desc } = ordemAtivos;
    linhas.sort((x, y) => {
        const vx = x[campo] ?? -Infinity, vy = y[campo] ?? -Infinity;
        const c = typeof vx === 'string' ? vx.localeCompare(vy) : vx - vy;
        return desc ? -c : c;
    });
    document.querySelectorAll('.tabela-ativos th[data-ordenar]').forEach(th => {
        if (th.dataset.ordenar === campo) th.setAttribute('aria-sort', desc ? 'descending' : 'ascending');
        else th.removeAttribute('aria-sort');
    });

    const maxAbs = Math.max(...linhas.map(l => Math.abs(l.rendPct)), 1);
    const sinal = (v) => (v > 0.004 ? '+' : v < -0.004 ? '−' : '') + num(Math.abs(v));
    $('tb-evol-ativos').innerHTML = linhas.map(l => {
        const larg = Math.min(50, Math.abs(l.rendPct) / maxAbs * 50);
        const barra = `<span class="rend-barra"><i style="${l.rendPct >= 0 ? 'left:50%' : 'right:50%'};width:${larg.toFixed(1)}%;background:${l.rendPct >= 0 ? TC.alta : TC.baixa}"></i></span>`;
        return `<tr>
            <td><strong><a href="#" class="link-ativo" data-ver-ativo="${esc(l.ticker)}">${esc(l.ticker)}</a></strong><span class="ativo-nome">${esc(l.a?.nome || '')}</span></td>
            <td class="num">${qtdFmt(l.qtd)}</td>
            <td class="num">${num(l.pm)}</td>
            <td class="num">${num(l.custo)}</td>
            <td class="num">${l.cotacao != null ? num(l.cotacao) : '—'}</td>
            <td class="num ${classe(l.dia)}">${l.dia != null ? `<span class="seta-dia">${seta(l.dia)}${pct(l.dia)}</span>` : '—'}</td>
            <td class="num">${num(l.valor)}${l.cotacao == null ? ' <span class="sutil" title="Sem cotação: usando o preço médio">*</span>' : ''}</td>
            <td class="num ${classe(l.rend)}">${sinal(l.rend)}</td>
            <td class="num ${classe(l.rendPct)}">${pct(l.rendPct)}${barra}</td>
            <td>${sparkline(l.precos, l.pm)}</td>
        </tr>`;
    }).join('') || '<tr><td colspan="10" class="vazio">Nenhum ativo em posição nas carteiras selecionadas.</td></tr>';

    const tCusto = linhas.reduce((s, l) => s + l.custo, 0), tValor = linhas.reduce((s, l) => s + l.valor, 0);
    const tRend = tValor - tCusto, tPct = tCusto > 0 ? tRend / tCusto * 100 : 0;
    $('tf-evol-ativos').innerHTML = !linhas.length ? '' : `<tr>
        <td>Total (${linhas.length} ativo${linhas.length > 1 ? 's' : ''})</td><td></td><td></td>
        <td class="num">${num(tCusto)}</td><td></td><td></td>
        <td class="num">${num(tValor)}</td>
        <td class="num ${classe(tRend)}">${sinal(tRend)}</td>
        <td class="num ${classe(tPct)}">${pct(tPct)}</td><td></td>
    </tr>`;

    // ---------- celular: cartões ----------
    $('ordem-ativos-cel').value = `${campo}|${desc ? 'desc' : 'asc'}`;
    const cel = (rot, val, cls = '') => `<div><span>${rot}</span><strong class="${cls}">${val}</strong></div>`;
    $('m-evol-ativos').innerHTML = linhas.map(l => `
        <article class="ativo-card">
            <div class="ac-topo">
                <div class="ac-nome"><strong><a href="#" class="link-ativo" data-ver-ativo="${esc(l.ticker)}">${esc(l.ticker)}</a></strong><small>${esc(l.a?.nome || '')}</small></div>
                <div class="ac-rend ${classe(l.rendPct)}">
                    <strong>${seta(l.rendPct)}${pct(l.rendPct)}</strong>
                    <small>${sinal(l.rend)}</small>
                </div>
            </div>
            <div class="ac-spark">${sparkline(l.precos, l.pm, 320, 44)}</div>
            <div class="ac-grade">
                ${cel('Quant.', qtdFmt(l.qtd))}
                ${cel('Preço médio', num(l.pm))}
                ${cel('Cotação', l.cotacao != null ? num(l.cotacao) : '—')}
                ${cel('Investido', num(l.custo))}
                ${cel('Valor atual', num(l.valor) + (l.cotacao == null ? '*' : ''))}
                ${cel('Dia', l.dia != null ? seta(l.dia) + pct(l.dia) : '—', classe(l.dia))}
            </div>
        </article>`).join('') || '<p class="sutil">Nenhum ativo em posição nas carteiras selecionadas.</p>';
    if (linhas.length) {
        $('m-evol-ativos').innerHTML += `
        <div class="ativo-card total">
            <div class="ac-topo">
                <div class="ac-nome"><strong>Total</strong><small>${linhas.length} ativo${linhas.length > 1 ? 's' : ''} · investido ${brl.format(tCusto)}</small></div>
                <div class="ac-rend ${classe(tPct)}"><strong>${seta(tPct)}${pct(tPct)}</strong><small>${sinal(tRend)}</small></div>
            </div>
            <div class="ac-grade dois">${cel('Valor atual', brl.format(tValor))}${cel('Rendimento', sinal(tRend), classe(tRend))}</div>
        </div>`;
    }
}

$('ordem-ativos-cel').addEventListener('change', (e) => {
    const [campo, sentido] = e.target.value.split('|');
    ordemAtivos = { campo, desc: sentido === 'desc' };
    renderEvolucao();
});

// ====================================================================
// GRÁFICOS: evolução dos ativos (página própria)
//  Medidas por dia (fechamentos gravados + "Agora"):
//   rent    → preço do dia / preço médio do dia − 1 (PM só com as ordens até aquela data)
//   valor   → quantidade do dia × preço do dia
//   cotacao → preço do dia
//  Botões (chips) ligam/desligam cada ativo; "Carteira (total)" soma os selecionados.
// ====================================================================
let medidaAtivos = 'rent';
const ativosOcultos = new Set();
let mostrarTotalAtivos = false;

document.addEventListener('click', (e) => {
    const bm = e.target.closest('#seg-medida [data-medida]');
    if (bm) {
        medidaAtivos = bm.dataset.medida;
        document.querySelectorAll('#seg-medida button').forEach(x => x.classList.toggle('ativo', x === bm));
        renderGraficos();
        return;
    }
    const chip = e.target.closest('[data-chip-ativo]');
    if (chip) {
        const t = chip.dataset.chipAtivo;
        if (t === '__total') mostrarTotalAtivos = !mostrarTotalAtivos;
        else if (ativosOcultos.has(t)) ativosOcultos.delete(t); else ativosOcultos.add(t);
        renderGraficos();
    }
});

function renderGraficos() {
    if (abaAtual !== 'graficos') return;
    if (!window.Chart) { aviso('Biblioteca de gráficos não carregou (verifique a internet).'); return; }
    const cids = cidsEscopo();
    const R = resumoPeriodo(cids);
    const base = R.base, datas = base.datas.slice(R.ini);
    const celular = window.matchMedia('(max-width: 760px)').matches;

    // ativos em posição hoje (maior valor primeiro — mesmas cores da alocação)
    const agora = new Map();
    for (const p of calcularPosicoes().values()) {
        if (!cids.has(p.carteira_id) || p.qtd <= 0) continue;
        const g = agora.get(p.ativo_id) || { a: ativoDe(p.ativo_id), qtd: 0, custo: 0, valor: 0, cot: null };
        const v = valorDe(p);
        g.qtd += p.qtd; g.custo += p.custo; g.valor += v.valor; g.cot = v.cot;
        agora.set(p.ativo_id, g);
    }
    const lista = [...agora.values()].sort((x, y) => y.valor - x.valor).map((g, i) => {
        const t = normTicker(g.a?.ticker);
        // série diária do ativo
        const serie = datas.map(d => {
            const preco = base.precosPorData.get(d)?.[t];
            if (preco == null) return null;
            let qtd = 0, custo = 0;
            for (const p of base.posPorData.get(d).values()) {
                if (p.ativo_id === g.a.id && cids.has(p.carteira_id) && p.qtd > 0) { qtd += p.qtd; custo += p.custo; }
            }
            if (qtd <= 0) return null;
            return { preco, qtd, custo, valor: qtd * preco, rent: (preco / (custo / qtd) - 1) * 100 };
        });
        const rentAtual = g.custo > 0 ? (g.valor / g.custo - 1) * 100 : 0;
        return { ...g, t, cor: CORES[i % CORES.length], serie, rentAtual, pm: g.custo / g.qtd };
    });

    // ---------- chips ----------
    $('chips-ativos').innerHTML = lista.map(l => {
        const on = !ativosOcultos.has(l.t);
        return `<button type="button" class="chip-ativo ${on ? 'on' : ''}" data-chip-ativo="${esc(l.t)}" aria-pressed="${on}">
            <i style="background:${l.cor}"></i><strong>${esc(l.t)}</strong>
            <span class="mono ${classe(l.rentAtual)}">${pct(l.rentAtual)}</span></button>`;
    }).join('') + (lista.length && medidaAtivos !== 'cotacao' ? `
        <button type="button" class="chip-ativo total ${mostrarTotalAtivos ? 'on' : ''}" data-chip-ativo="__total" aria-pressed="${mostrarTotalAtivos}">
            <i class="tracejado"></i>Carteira (total)</button>` : '');

    // ---------- gráfico ----------
    const pega = (s) => s == null ? null : +(medidaAtivos === 'rent' ? s.rent : medidaAtivos === 'valor' ? s.valor : s.preco).toFixed(2);
    const datasets = lista.map(l => ({
        label: l.t, data: l.serie.map(pega), hidden: ativosOcultos.has(l.t),
        borderColor: l.cor, backgroundColor: l.cor, borderWidth: 2, tension: .25,
        pointRadius: datas.length > 40 ? 0 : 2, pointHoverRadius: 4
    }));
    if (mostrarTotalAtivos && medidaAtivos !== 'cotacao') {
        const visiveis = lista.filter(l => !ativosOcultos.has(l.t));
        datasets.push({
            label: 'Carteira (total)', borderColor: TC.texto, backgroundColor: TC.texto, borderDash: [6, 4], borderWidth: 2.5, tension: .25, pointRadius: 0,
            data: datas.map((_, k) => {
                let v = 0, c = 0, tem = false;
                for (const l of visiveis) { const s = l.serie[k]; if (s) { v += s.valor; c += s.custo; tem = true; } }
                if (!tem) return null;
                return +(medidaAtivos === 'rent' ? (v / c - 1) * 100 : v).toFixed(2);
            })
        });
    }
    const fmt = {
        rent: [v => num(v, 0) + '%', v => pct(v)],
        valor: [brlCurto, v => brl.format(v)],
        cotacao: [v => num(v), v => brl.format(v)]
    }[medidaAtivos];
    const opcoes = opcoesLinha(fmt[0], R.rotulosLongos, fmt[1], false);
    opcoes.plugins.tooltip.itemSort = (a, b) => (b.raw ?? -Infinity) - (a.raw ?? -Infinity);
    if (medidaAtivos === 'rent') {
        opcoes.scales.y.grid = { color: (c) => c.tick?.value === 0 ? TC.bordaForte : TC.linha, lineWidth: (c) => c.tick?.value === 0 ? 1.5 : 1 };
    }
    desenhar('g-ativos', { type: 'line', data: { labels: R.rotulos, datasets }, options: opcoes });

    $('g-ativos-nota').textContent = !lista.length ? 'Nenhum ativo em posição nas carteiras selecionadas.'
        : ({
            rent: 'Quanto cada ativo está acima (positivo) ou abaixo (negativo) do seu preço médio em cada dia. ',
            valor: 'Quanto valia a sua posição em cada ativo em cada dia (quantidade × preço de fechamento). ',
            cotacao: 'Preço de fechamento de cada ativo em cada dia. '
          })[medidaAtivos] + (celular ? 'Toque' : 'Clique') + ' nos botões acima para esconder ou mostrar um ativo.';

    // ---------- tabela / cartões ----------
    const linhas = lista.map(l => {
        const rents = l.serie.filter(Boolean).map(s => s.rent);
        const primeira = DB.ordens.filter(o => o.ativo_id === l.a.id && o.tipo === 'C' && cids.has(o.carteira_id))
            .map(o => o.data_ordem).sort()[0];
        return {
            ...l, primeira,
            max: rents.length ? Math.max(...rents, l.rentAtual) : null,
            min: rents.length ? Math.min(...rents, l.rentAtual) : null,
            precos: l.serie.filter(Boolean).map(s => s.preco)
        };
    });
    const pc = (v) => v == null ? '—' : pct(v);
    $('tb-graficos').innerHTML = linhas.map(l => `<tr>
        <td><i class="cor-ativo" style="background:${l.cor}"></i><strong><a href="#" class="link-ativo" data-ver-ativo="${esc(l.t)}">${esc(l.t)}</a></strong><span class="ativo-nome">${esc(l.a?.nome || '')}</span></td>
        <td class="num">${l.primeira ? dataBR(l.primeira).slice(0, 5) + '/' + l.primeira.slice(2, 4) : '—'}</td>
        <td class="num">${num(l.pm)}</td>
        <td class="num">${l.cot ? num(l.cot.preco) : '—'}</td>
        <td class="num ${classe(l.max)}">${pc(l.max)}</td>
        <td class="num ${classe(l.min)}">${pc(l.min)}</td>
        <td class="num ${classe(l.rentAtual)}">${seta(l.rentAtual)}${pct(l.rentAtual)}</td>
        <td>${sparkline(l.precos, l.pm)}</td>
    </tr>`).join('') || '<tr><td colspan="8" class="vazio">Nenhum ativo em posição nas carteiras selecionadas.</td></tr>';

    const cel = (rot, val, cls = '') => `<div><span>${rot}</span><strong class="${cls}">${val}</strong></div>`;
    $('m-graficos').innerHTML = linhas.map(l => `
        <article class="ativo-card">
            <div class="ac-topo">
                <div class="ac-nome"><strong><i class="cor-ativo" style="background:${l.cor}"></i><a href="#" class="link-ativo" data-ver-ativo="${esc(l.t)}">${esc(l.t)}</a></strong><small>${esc(l.a?.nome || '')}</small></div>
                <div class="ac-rend ${classe(l.rentAtual)}"><strong>${seta(l.rentAtual)}${pct(l.rentAtual)}</strong><small>sobre o PM</small></div>
            </div>
            <div class="ac-grade">
                ${cel('1ª compra', l.primeira ? dataBR(l.primeira) : '—')}
                ${cel('Preço médio', num(l.pm))}
                ${cel('Cotação', l.cot ? num(l.cot.preco) : '—')}
                ${cel('Máxima', pc(l.max), classe(l.max))}
                ${cel('Mínima', pc(l.min), classe(l.min))}
                ${cel('Variação', pct(l.rentAtual), classe(l.rentAtual))}
            </div>
        </article>`).join('') || '<p class="sutil">Nenhum ativo em posição nas carteiras selecionadas.</p>';
}


// ====================================================================
// DETALHE DE UM ATIVO
//  Cotação + dados de mercado + histórico (brapi: /api/quote/X?range=3mo&interval=1d,
//  máximo do plano gratuito) unido aos fechamentos gravados no banco, posição,
//  ordens, proventos e gráfico com preço médio e marcas de compra/venda.
// ====================================================================
const CHAVE_DET_ATIVO = 'det_ativo_sel';
let detTicker = lerLocal(CHAVE_DET_ATIVO, '');
let detMedida = 'preco';
let detFechTodos = false;
const DETALHE = {};   // ticker -> { em, r, semHistorico } | { em, erro }

function abrirDetalheAtivo(ticker) {
    detTicker = normTicker(ticker);
    gravarLocal(CHAVE_DET_ATIVO, detTicker);
    detFechTodos = false;
    if (abaAtual === 'ativo') renderDetalheAtivo(); else mostrarAba('ativo');
}

async function consultarDetalhe(t, forcar) {
    const d = DETALHE[t];
    if (!forcar && d && Date.now() - d.em < intervaloAutoMs()) return d;
    const token = SEM_TOKEN.has(t) ? '' : lerLocal(CHAVE_TOKEN, '');
    const tk = token ? '&token=' + encodeURIComponent(token) : '';
    const base = `https://brapi.dev/api/quote/${encodeURIComponent(t)}`;
    let erro = '';
    for (const [qs, semHist] of [['?range=3mo&interval=1d', false], ['?', true]]) {
        try {
            const res = await buscar(base + qs + tk, {}, 15000);
            if (!res.ok) throw new Error('HTTP ' + res.status);
            const r = (await res.json()).results?.[0];
            if (!r || r.regularMarketPrice == null) throw new Error('sem cotação');
            DETALHE[t] = { em: Date.now(), r, semHistorico: semHist || !(r.historicalDataPrice || []).length };
            // aproveita para atualizar a cotação usada no resto do portal
            COTACOES[t] = { preco: Number(r.regularMarketPrice), variacao: Number(r.regularMarketChangePercent || 0),
                anterior: r.regularMarketPreviousClose != null ? Number(r.regularMarketPreviousClose) : null,
                mercado: tempoMs(r.regularMarketTime), em: Date.now(),
                abertura: r.regularMarketOpen != null ? Number(r.regularMarketOpen) : null,
                maxima: r.regularMarketDayHigh != null ? Number(r.regularMarketDayHigh) : null,
                minima: r.regularMarketDayLow != null ? Number(r.regularMarketDayLow) : null,
                volume: r.regularMarketVolume != null ? Number(r.regularMarketVolume) : null };
            registrarIntradia(t, COTACOES[t]);
            return DETALHE[t];
        } catch (e) { erro = e.message; }
    }
    DETALHE[t] = { em: Date.now(), erro };
    return DETALHE[t];
}

function opcoesSelAtivo() {
    const cids = cidsEscopo();
    const emPos = new Map();
    for (const p of calcularPosicoes().values()) {
        if (cids.has(p.carteira_id) && p.qtd > 0) emPos.set(p.ativo_id, (emPos.get(p.ativo_id) || 0) + valorDe(p).valor);
    }
    const comPos = [...emPos.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => ativoDe(id)).filter(Boolean);
    const outros = DB.ativos.filter(a => !emPos.has(a.id)).sort((a, b) => a.ticker.localeCompare(b.ticker));
    return { comPos, outros };
}

function renderSelAtivo() {
    const { comPos, outros } = opcoesSelAtivo();
    const op = (a) => `<option value="${esc(a.ticker)}">${esc(a.ticker)}${a.nome ? ' — ' + esc(a.nome) : ''}</option>`;
    const conhecido = [...comPos, ...outros].some(a => a.ticker === detTicker);
    $('sel-ativo').innerHTML =
        (comPos.length ? `<optgroup label="Em carteira">${comPos.map(op).join('')}</optgroup>` : '') +
        (outros.length ? `<optgroup label="Outros cadastrados">${outros.map(op).join('')}</optgroup>` : '') +
        (detTicker && !conhecido ? `<optgroup label="Consultado"><option value="${esc(detTicker)}">${esc(detTicker)}</option></optgroup>` : '');
    if (!detTicker) detTicker = (comPos[0] || outros[0])?.ticker || '';
    $('sel-ativo').value = detTicker;
}

$('sel-ativo').addEventListener('change', (e) => abrirDetalheAtivo(e.target.value));
$('form-outro-ativo').addEventListener('submit', (e) => {
    e.preventDefault();
    const t = normTicker($('outro-ativo').value);
    if (!t) return;
    $('outro-ativo').value = '';
    abrirDetalheAtivo(t);
});
$('btn-ordem-ativo').addEventListener('click', async () => {
    let a = DB.ativos.find(x => x.ticker === detTicker);
    if (!a) {
        if (!confirm(`${detTicker} não está cadastrado. Cadastrar agora para lançar a ordem?`)) return;
        a = await cadastrarAtivoRapido(detTicker);
        if (!a) return;
    }
    mostrarAba('ordens');
    cancelarEdicao('ordem');
    buscaOrdem.definir(a.id);
    atualizarInfoOrdem();
    $('ordem-qtd').focus();
});
$('btn-fech-todos').addEventListener('click', () => { detFechTodos = !detFechTodos; renderDetalheAtivo(); });
document.addEventListener('click', (e) => {
    const b = e.target.closest('#seg-det-medida [data-det-medida]');
    if (!b) return;
    detMedida = b.dataset.detMedida;
    document.querySelectorAll('#seg-det-medida button').forEach(x => x.classList.toggle('ativo', x === b));
    renderDetalheAtivo();
});

let detSeq = 0;
async function renderDetalheAtivo(forcar = false) {
    if (abaAtual !== 'ativo') return;
    renderSelAtivo();
    const t = detTicker;
    if (!t) {
        $('det-cotacao').innerHTML = '<p class="sutil">Cadastre um ativo ou digite um ticker acima.</p>';
        ['det-mercado', 'det-posicao', 'tb-det-ordens', 'tb-det-prov', 'tb-det-fech'].forEach(id => $(id).innerHTML = '');
        return;
    }
    const seq = ++detSeq;
    // 1) desenha já com o que tem; 2) busca histórico/dados de mercado e redesenha
    desenharDetalhe(t, DETALHE[t]);
    desenharDia(t);
    const d = await consultarDetalhe(t, forcar);
    if (seq === detSeq && abaAtual === 'ativo') desenharDetalhe(t, d);
    await consultarIntradia(t, forcar);
    if (seq === detSeq && abaAtual === 'ativo') desenharDia(t);
}

// ====================================================================
// DETALHE: evolução do dia (gráfico intradiário)
//  1º tenta a brapi (range=1d&interval=5m — pode exigir plano pago);
//  senão usa os pontos que o próprio portal registrou neste navegador
//  a cada busca de cotação durante o pregão.
// ====================================================================
const CHAVE_INTRADIA = 'intradia_v1';
const INTRADIA = {};   // ticker -> { em, pts:[[ms, preco]] } | { em, erro }

function registrarIntradia(t, c) {
    if (!c || c.preco == null || cotacaoDeOntem(t)) return;
    const a = agoraSP();
    if (!a.diaUtil || a.minutos < 10 * 60 || a.minutos > FECHAMENTO_MIN) return;
    let reg = lerLocal(CHAVE_INTRADIA, {});
    if (reg.data !== a.data) reg = { data: a.data, pts: {} };
    const lista = reg.pts[t] || (reg.pts[t] = []);
    const ms = c.em || Date.now();
    const ult = lista[lista.length - 1];
    if (ult && ms - ult[0] < 60 * 1000) ult[1] = c.preco;     // mesma busca: só atualiza
    else lista.push([ms, c.preco]);
    if (lista.length > 400) lista.splice(0, lista.length - 400);
    gravarLocal(CHAVE_INTRADIA, reg);
}

function pontosRegistrados(t) {
    const reg = lerLocal(CHAVE_INTRADIA, {});
    return reg.data === hojeSP() ? (reg.pts?.[t] || []) : [];
}

async function consultarIntradia(t, forcar) {
    const d = INTRADIA[t];
    if (!forcar && d && Date.now() - d.em < (d.erro ? 60 * 60 * 1000 : intervaloAutoMs())) return d;
    const token = SEM_TOKEN.has(t) ? '' : lerLocal(CHAVE_TOKEN, '');
    try {
        const res = await buscar(`https://brapi.dev/api/quote/${encodeURIComponent(t)}?range=1d&interval=5m` +
                                 (token ? '&token=' + encodeURIComponent(token) : ''), {}, 15000);
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const r = (await res.json()).results?.[0];
        const hoje = hojeSP();
        const pts = (r?.historicalDataPrice || []).map(h => {
            const ms = typeof h.date === 'number' ? (h.date < 1e12 ? h.date * 1000 : h.date) : Date.parse(h.date);
            return [ms, h.close != null ? Number(h.close) : null];
        }).filter(([ms, v]) => ms && v != null && agoraSP(ms).data === hoje).sort((x, y) => x[0] - y[0]);
        if (pts.length < 2) throw new Error('sem pontos intradiários');
        INTRADIA[t] = { em: Date.now(), pts };
    } catch (e) {
        INTRADIA[t] = { em: Date.now(), erro: e.message };
    }
    return INTRADIA[t];
}

function desenharDia(t) {
    const cids = cidsEscopo();
    const c = COTACOES[t];
    const det = DETALHE[t]?.r || {};
    const anterior = c?.anterior ?? (det.regularMarketPreviousClose != null ? Number(det.regularMarketPreviousClose) : null);
    const abertura = c?.abertura ?? (det.regularMarketOpen != null ? Number(det.regularMarketOpen) : null);
    const deOntem = cotacaoDeOntem(t);
    const a = agoraSP();
    const n = (v) => v == null || !isFinite(v) ? '—' : num(v);

    // ---------- pontos ----------
    const bra = INTRADIA[t];
    let pts, fonte;
    if (bra?.pts) { pts = bra.pts.slice(); fonte = 'brapi, um ponto a cada 5 min (a máxima e a mínima do dia podem ter acontecido entre dois pontos)'; }
    else {
        pts = pontosRegistrados(t).slice();
        fonte = 'registrado pelo portal a cada busca de cotação (o gráfico vai se formando ao longo do dia)';
        if (abertura != null && a.diaUtil && a.minutos >= 10 * 60) {
            const ms10 = Date.parse(`${a.data}T10:00:00-03:00`);
            if (!pts.length || pts[0][0] > ms10) pts.unshift([ms10, abertura]);   // começa na abertura
        }
    }
    if (c && !deOntem) {
        const ult = pts[pts.length - 1];
        if (!ult || Math.abs(ult[1] - c.preco) > 1e-9) pts.push([c.em || Date.now(), c.preco]);
    }
    if (deOntem) pts = [];

    // ---------- resultado do dia da posição ----------
    const D = dadosDoDia(cids);
    const linha = D.linhas.find(l => l.t === t);

    // ---------- números ----------
    const varDia = c?.variacao != null ? c.variacao : c && anterior ? (c.preco / anterior - 1) * 100 : null;
    const st = (rot, val, cls = '') => `<div><span>${rot}</span><strong class="${cls}">${val}</strong></div>`;
    $('dia-ativo-numeros').innerHTML =
        st('Fech. anterior', n(anterior)) + st('Abertura', n(abertura)) +
        st('Mínima', n(c?.minima ?? det.regularMarketDayLow)) + st('Máxima', n(c?.maxima ?? det.regularMarketDayHigh)) +
        st('Agora', deOntem ? '<span class="tag-ontem">ainda de ontem</span>' : n(c?.preco)) +
        st('Variação', deOntem || varDia == null ? '—' : `${seta(varDia)}${pct(varDia)}`, deOntem ? '' : classe(varDia)) +
        st('Var. R$ / ação', deOntem || !c || anterior == null ? '—' : sinalBrl(c.preco - anterior), deOntem ? '' : classe(c && anterior != null ? c.preco - anterior : null)) +
        st('Resultado da posição', linha?.resultado != null ? sinalBrl(linha.resultado) : '—', classe(linha?.resultado));

    // ---------- gráfico ----------
    const rotulos = pts.map(p => horaSP(p[0]));
    const valores = pts.map(p => +p[1].toFixed(2));
    const sobe = valores.length ? valores[valores.length - 1] >= (anterior ?? valores[0]) : true;
    const cor = sobe ? TC.alta : TC.baixa;
    const datasets = [{
        label: 'Preço', data: valores, borderColor: cor, borderWidth: 2.2, tension: .25,
        pointRadius: valores.length > 30 ? 0 : 3, pointHoverRadius: 5, pointBackgroundColor: cor,
        fill: anterior != null ? { target: { value: anterior }, above: TC.altaA, below: TC.baixaA } : false
    }];
    if (anterior != null && valores.length) datasets.push({
        label: 'Fechamento anterior', data: valores.map(() => anterior), borderColor: TC.sutil, borderDash: [5, 4],
        borderWidth: 1.2, pointRadius: 0, fill: false
    });
    const pmPos = linha && linha.qtd > 0 ? (() => {
        let q = 0, k = 0;
        for (const p of calcularPosicoes().values()) if (cids.has(p.carteira_id) && p.qtd > 0 && ativoDe(p.ativo_id)?.ticker === t) { q += p.qtd; k += p.custo; }
        return q ? k / q : null;
    })() : null;
    const mostrarPM = pmPos != null && valores.length && Math.abs(pmPos / valores[valores.length - 1] - 1) < 0.08;   // só se estiver perto (senão achata o gráfico)
    if (mostrarPM) datasets.push({ label: 'Seu preço médio', data: valores.map(() => +pmPos.toFixed(2)), borderColor: TC.roxo, borderDash: [2, 3], borderWidth: 1.2, pointRadius: 0, fill: false });

    const opcoes = opcoesLinha(v => num(v), rotulos, v => brl.format(v), false);
    opcoes.plugins.tooltip.callbacks.label = (ctx) => {
        if (ctx.dataset.label !== 'Preço') return ` ${ctx.dataset.label}: ${brl.format(ctx.raw)}`;
        return ` Preço: ${brl.format(ctx.raw)}${anterior ? ` (${pct((ctx.raw / anterior - 1) * 100)})` : ''}`;
    };
    if (window.Chart) desenhar('g-dia-ativo', { type: 'line', data: { labels: rotulos, datasets }, options: opcoes });

    $('dia-ativo-leg-pm').classList.toggle('oculto', !mostrarPM);
    $('dia-ativo-nota').textContent = deOntem
        ? 'O pregão de hoje ainda não chegou na brapi (atraso de ~30 min no plano gratuito).'
        : !a.diaUtil ? 'Hoje não tem pregão.'
        : pts.length < 2 ? `Ainda poucos pontos para o gráfico. Fonte: ${fonte}.`
        : `${pts.length} pontos de ${rotulos[0]} a ${rotulos[rotulos.length - 1]} · fonte: ${fonte}.`;
}

function desenharDetalhe(t, det) {
    const cids = cidsEscopo();
    const a = DB.ativos.find(x => x.ticker === t);
    const r = det?.r || {};
    const cot = COTACOES[t];
    // UMA fonte para todos os números do dia: a cotação mais recente (COTACOES é atualizada
    // pela busca automática e também pela consulta do detalhe). Os dados de r só entram se faltar.
    const rNum = (v) => v != null && isFinite(Number(v)) ? Number(v) : null;
    const preco = cot?.preco ?? rNum(r.regularMarketPrice);
    const varDia = cot?.variacao ?? rNum(r.regularMarketChangePercent);
    const dia = {
        anterior: cot?.anterior ?? rNum(r.regularMarketPreviousClose),
        abertura: cot?.abertura ?? rNum(r.regularMarketOpen),
        maxima: cot?.maxima ?? rNum(r.regularMarketDayHigh),
        minima: cot?.minima ?? rNum(r.regularMarketDayLow),
        volume: cot?.volume ?? rNum(r.regularMarketVolume),
        hora: cot?.mercado || cot?.em || tempoMs(r.regularMarketTime)
    };
    const nome = r.longName || r.shortName || a?.nome || '';
    const n = (v, dec = 2) => v == null || !isFinite(v) ? '—' : num(v, dec);

    // ---------- aviso ----------
    const av = $('det-aviso');
    const msgAviso = det?.erro && cot?.fonte === 'planilha'
        ? `Cotação e dados do dia vêm da planilha Google. Histórico de 3 meses, valor de mercado e P/L dependem da brapi, que não respondeu (${det.erro})${String(det.erro).includes('429') ? ' — cota do plano gratuito esgotada; ela renova sozinha (veja a data em brapi.dev/dashboard)' : ''}.`
        : det?.erro
        ? `Não consegui buscar ${t} na brapi (${det.erro}). ${lerLocal(CHAVE_TOKEN, '') ? 'Confira se o ticker existe.' : 'Sem token só PETR4, VALE3, MGLU3 e ITUB4 funcionam — cadastre o token em Configurações.'}`
        : cotacaoDeOntem(t) ? `Início do pregão: a brapi gratuita tem ~30 min de atraso e ainda está mostrando o FECHAMENTO DE ONTEM (${preco != null ? num(preco) : '—'}) e a variação de ontem. O preço de hoje aparece sozinho em alguns minutos.`
        : det?.semHistorico ? 'A brapi não devolveu o histórico de preços para o seu plano; o gráfico usa só os fechamentos gravados pelo portal.' : '';
    av.textContent = msgAviso; av.classList.toggle('oculto', !msgAviso);
    const deOntem = cotacaoDeOntem(t);

    // ---------- cotação ----------
    $('det-cotacao').innerHTML = `
        <div class="det-id">
            ${r.logourl ? `<img src="${esc(r.logourl)}" alt="" class="det-logo" onerror="this.remove()">` : ''}
            <div><h2>${esc(t)}</h2><span class="sutil">${esc(nome)}${a ? ' · ' + (TIPOS_ATIVO[a.tipo] || a.tipo) : ''}</span></div>
        </div>
        <div class="det-preco">
            <span class="grande">${preco != null ? brl.format(preco) : '—'}</span>
            ${varDia != null ? `<span class="var ${classe(varDia)}">${seta(varDia)}${pct(varDia)} ${deOntem ? 'ontem' : 'hoje'}</span>` : ''}
            ${deOntem ? '<span class="tag-ontem">fechamento de ontem</span>' : ''}
        </div>
        <span class="sutil">${deOntem ? 'o preço de hoje ainda não chegou na brapi (atraso de ~30 min no plano gratuito)'
            : dia.hora ? `cotação ${quandoSP(dia.hora)} · ${cot?.fonte === 'planilha' ? 'planilha Google' : 'brapi'} · atraso de ~20–30 min` : det ? '' : 'carregando…'}</span>`;

    // ---------- dados de mercado ----------
    const min52 = r.fiftyTwoWeekLow, max52 = r.fiftyTwoWeekHigh;
    const pos52 = preco != null && min52 != null && max52 > min52 ? Math.max(0, Math.min(100, (preco - min52) / (max52 - min52) * 100)) : null;
    const item = (rot, val) => `<div><span>${rot}</span><strong>${val}</strong></div>`;
    $('det-mercado').innerHTML = `
        <div class="painel-topo"><h2>Informações de mercado</h2></div>
        <div class="det-grade">
            ${item('Abertura', n(dia.abertura))}
            ${item('Fech. anterior', n(dia.anterior))}
            ${item('Máxima do dia', n(dia.maxima))}
            ${item('Mínima do dia', n(dia.minima))}
            ${item('Volume (qtd)', dia.volume ? Number(dia.volume).toLocaleString('pt-BR') : '—')}
            ${item('Volume (R$)', dia.volume && preco ? bilhoes(dia.volume * preco) : '—')}
            ${item('Valor de mercado', r.marketCap ? bilhoes(Number(r.marketCap)) : '—')}
            ${item('P/L', n(r.priceEarnings))}
            ${item('LPA', n(r.earningsPerShare))}
        </div>
        ${pos52 != null ? `<div class="faixa52">
            <span>52 semanas</span>
            <div class="faixa52-barra"><i style="left:${pos52.toFixed(1)}%"></i></div>
            <div class="faixa52-val"><span>mín ${n(min52)}</span><span>máx ${n(max52)}</span></div>
        </div>` : ''}`;

    // ---------- posição ----------
    const posicoes = [...calcularPosicoes().values()].filter(p => cids.has(p.carteira_id) && ativoDe(p.ativo_id)?.ticker === t);
    let qtd = 0, custo = 0, real = 0, prov = 0;
    for (const p of posicoes) { qtd += p.qtd; custo += p.custo; real += p.realizado; prov += p.proventos; }
    const pm = qtd > 0 ? custo / qtd : null;
    const valor = qtd > 0 ? qtd * (preco ?? pm) : 0;
    const rend = valor - custo, rendPct = custo > 0 ? rend / custo * 100 : null;
    let totalCart = 0;
    for (const p of calcularPosicoes().values()) if (cids.has(p.carteira_id) && p.qtd > 0) totalCart += valorDe(p).valor;
    $('det-posicao').innerHTML = !posicoes.length
        ? kpi('Sua posição', '—', a ? 'Nenhuma ordem deste ativo nas carteiras selecionadas.' : 'Ativo não cadastrado — use "+ Ordem deste ativo" para começar.')
        : kpi('Quantidade', qtdFmt(qtd), pm != null ? `preço médio ${brl.format(pm)}` : 'posição zerada') +
          kpi('Investido', brl.format(custo), totalCart && qtd ? `${num(valor / totalCart * 100, 1)}% das carteiras` : '') +
          kpi('Valor atual', brl.format(valor), preco != null && qtd ? `${qtdFmt(qtd)} × ${num(preco)}` : '') +
          kpi('Rendimento s/ PM', rendPct != null ? pct(rendPct) : '—', qtd ? `${seta(rend)}${sinalBrl(rend)}` : '', classe(rendPct), classe(rend)) +
          kpi('Realizado + proventos', sinalBrl(real + prov), `vendas ${sinalBrl(real)} · proventos ${brl.format(prov)}`, classe(real + prov));

    // ---------- histórico: brapi + fechamentos gravados + agora ----------
    const hist = new Map();   // data -> {close, open, high, low, vol}
    for (const h of (r.historicalDataPrice || [])) {
        const ms = typeof h.date === 'number' ? (h.date < 1e12 ? h.date * 1000 : h.date) : Date.parse(h.date);
        if (!ms || h.close == null) continue;
        hist.set(agoraSP(ms).data, { close: Number(h.close), open: h.open, high: h.high, low: h.low, vol: h.volume });
    }
    for (const f of DB.fechamentos) {
        const v = f.precos?.[t];
        if (v != null && !hist.has(f.data)) hist.set(f.data, { close: Number(v), salvo: true });
    }
    const hoje = hojeSP();
    if (preco != null) {
        const h = hist.get(hoje) || {};
        hist.set(hoje, { ...h, close: preco, open: dia.abertura ?? h.open, high: dia.maxima ?? h.high,
                         low: dia.minima ?? h.low, vol: dia.volume ?? h.vol, agora: true });
    }
    let datas = [...hist.keys()].sort();
    if (periodoDias > 0) { const corte = somaDias(hoje, -periodoDias); datas = datas.filter(d => d >= corte); }

    // preço médio e quantidade em cada data (só ordens até aquela data)
    const pmDia = datas.map(d => {
        let q = 0, c = 0;
        for (const p of calcularPosicoes(d).values()) {
            if (cids.has(p.carteira_id) && p.qtd > 0 && ativoDe(p.ativo_id)?.ticker === t) { q += p.qtd; c += p.custo; }
        }
        return q > 0 ? c / q : null;
    });

    // ---------- ordens (com PM após cada uma e resultado das vendas) ----------
    const ordens = DB.ordens.filter(o => cids.has(o.carteira_id) && ativoDe(o.ativo_id)?.ticker === t);
    const estado = {};   // por carteira
    const linhasOrd = ordens.map(o => {
        const s = estado[o.carteira_id] || (estado[o.carteira_id] = { q: 0, c: 0, pm: 0 });
        const q = Number(o.quantidade), pr = Number(o.preco), tx = Number(o.taxas || 0);
        let resultado = null;
        if (o.tipo === 'C') { s.c += q * pr + tx; s.q += q; s.pm = s.c / s.q; }
        else { resultado = q * (pr - s.pm) - tx; s.q -= q; s.c = s.pm * s.q; if (s.q <= 1e-9) { s.q = 0; s.c = 0; s.pm = 0; } }
        return { o, total: o.tipo === 'C' ? q * pr + tx : q * pr - tx, pmApos: s.q > 0 ? s.pm : null, resultado };
    });
    $('tb-det-ordens').innerHTML = [...linhasOrd].reverse().map(l => `<tr>
        <td>${dataBR(l.o.data_ordem).slice(0, 6) + l.o.data_ordem.slice(2, 4)}</td>
        <td class="col-opc">${esc(carteiraDe(l.o.carteira_id)?.nome)}</td>
        <td><span class="tag ${l.o.tipo === 'C' ? 'compra' : 'venda'}">${l.o.tipo === 'C' ? 'Compra' : 'Venda'}</span></td>
        <td class="num">${qtdFmt(l.o.quantidade)}</td>
        <td class="num">${num(l.o.preco)}</td>
        <td class="num col-opc">${num(l.total)}</td>
        <td class="num col-opc">${l.pmApos != null ? num(l.pmApos) : '—'}</td>
        <td class="num ${classe(l.resultado)}">${l.resultado != null ? (l.resultado > 0 ? '+' : l.resultado < 0 ? '−' : '') + num(Math.abs(l.resultado)) : '—'}</td>
    </tr>`).join('') || '<tr><td colspan="8" class="vazio">Nenhuma ordem deste ativo.</td></tr>';
    const comprado = linhasOrd.filter(l => l.o.tipo === 'C').reduce((s, l) => s + l.total, 0);
    $('det-ordens-info').textContent = ordens.length ? `${ordens.length} ordem(ns) · comprado ${brl.format(comprado)}` : '';

    // ---------- proventos ----------
    const nomesProv = { DIVIDENDO: 'Dividendo', JCP: 'JCP', RENDIMENTO: 'Rendimento' };
    const provs = DB.dividendos.filter(d => cids.has(d.carteira_id) && ativoDe(d.ativo_id)?.ticker === t);
    $('tb-det-prov').innerHTML = provs.map(d => `<tr>
        <td>${dataBR(d.data_pagamento)}</td>
        <td>${nomesProv[d.tipo] || d.tipo}<br><small class="sutil">${esc(carteiraDe(d.carteira_id)?.nome)}</small></td>
        <td class="num lucro">${brl.format(d.valor_total)}</td>
    </tr>`).join('') || '<tr><td colspan="3" class="vazio">Nenhum provento deste ativo.</td></tr>';
    const totProv = provs.reduce((s, d) => s + Number(d.valor_total), 0);
    $('det-prov-info').textContent = provs.length ? `total ${brl.format(totProv)}${custo > 0 ? ' · ' + num(totProv / custo * 100) + '% do investido' : ''}` : '';

    // ---------- gráfico ----------
    const closes = datas.map(d => hist.get(d).close);
    const idxData = (d) => datas.findIndex(x => x >= d);
    const marcas = { C: datas.map(() => null), V: datas.map(() => null) };
    const textos = { C: datas.map(() => []), V: datas.map(() => []) };
    for (const l of linhasOrd) {
        const i = idxData(l.o.data_ordem);
        if (i < 0 || (i === 0 && l.o.data_ordem < datas[0])) continue;
        const valorY = detMedida === 'preco' ? Number(l.o.preco) : (pmDia[i] ? (Number(l.o.preco) / pmDia[i] - 1) * 100 : 0);
        marcas[l.o.tipo][i] = +valorY.toFixed(2);
        textos[l.o.tipo][i].push(`${l.o.tipo === 'C' ? 'Compra' : 'Venda'} ${qtdFmt(l.o.quantidade)} × ${num(l.o.preco)} (${dataBR(l.o.data_ordem)})`);
    }
    const rotulos = datas.map(d => d === hoje && hist.get(d).agora ? 'Hoje' : dataBR(d).slice(0, 5));
    const rotulosLongos = datas.map(d => dataBR(d) + (d === hoje && hist.get(d).agora ? ' (cotação atual)' : ''));
    const pts = datas.length > 50 ? 0 : 2;
    const datasets = detMedida === 'preco' ? [
        { label: 'Fechamento', data: closes, borderColor: TC.azul, backgroundColor: TC.azulA, fill: true, tension: .2, pointRadius: pts, borderWidth: 2 },
        { label: 'Seu preço médio', data: pmDia.map(v => v != null ? +v.toFixed(2) : null), borderColor: TC.sutil2, borderDash: [5, 4], stepped: true, pointRadius: 0, borderWidth: 1.5, spanGaps: false }
    ] : [
        { label: 'Rendimento s/ PM', data: datas.map((d, i) => pmDia[i] ? +((closes[i] / pmDia[i] - 1) * 100).toFixed(2) : null), borderColor: TC.azul, backgroundColor: TC.azulA, fill: true, tension: .2, pointRadius: pts, borderWidth: 2, spanGaps: false }
    ];
    datasets.push(
        { label: 'Compra', data: marcas.C, textos: textos.C, showLine: false, pointStyle: 'triangle', pointRadius: 8, pointHoverRadius: 10, backgroundColor: TC.alta, borderColor: TC.fundo, borderWidth: 1 },
        { label: 'Venda', data: marcas.V, textos: textos.V, showLine: false, pointStyle: 'triangle', rotation: 180, pointRadius: 8, pointHoverRadius: 10, backgroundColor: TC.baixa, borderColor: TC.fundo, borderWidth: 1 }
    );
    const fmtEixo = detMedida === 'preco' ? (v => num(v)) : (v => num(v, 0) + '%');
    const fmtDica = detMedida === 'preco' ? (v => brl.format(v)) : (v => pct(v));
    const opcoes = opcoesLinha(fmtEixo, rotulosLongos, fmtDica, false);
    opcoes.spanGaps = true;
    opcoes.plugins.tooltip.filter = (c) => c.raw != null;
    opcoes.plugins.tooltip.callbacks.label = (c) => c.dataset.textos
        ? c.dataset.textos[c.dataIndex].map(x => ' ' + x)
        : ` ${c.dataset.label}: ${fmtDica(c.raw)}`;
    if (detMedida === 'rent') opcoes.scales.y.grid = { color: (c) => c.tick?.value === 0 ? TC.bordaForte : TC.linha };
    if (window.Chart) desenhar('g-det', { type: 'line', data: { labels: rotulos, datasets }, options: opcoes });
    $('det-graf-titulo').textContent = detMedida === 'preco' ? 'Histórico de preço' : 'Rendimento sobre o seu preço médio';
    const varPer = closes.length > 1 ? (closes.at(-1) / closes[0] - 1) * 100 : null;
    $('det-graf-nota').innerHTML = !datas.length ? 'Sem histórico ainda.' :
        `De ${dataBR(datas[0])} a ${dataBR(datas.at(-1))}: <span class="${classe(varPer)}">${varPer != null ? pct(varPer) : '—'}</span> no preço` +
        `${closes.length ? ` · mín ${num(Math.min(...closes))} · máx ${num(Math.max(...closes))}` : ''}. ` +
        (det?.semHistorico || det?.erro ? 'Histórico dos fechamentos gravados pelo portal.' : 'Histórico: brapi (até 3 meses no plano gratuito) + fechamentos gravados pelo portal.');

    // ---------- tabela de fechamentos ----------
    const desc = [...datas].reverse();
    const mostrar = detFechTodos ? desc : desc.slice(0, 20);
    $('tb-det-fech').innerHTML = mostrar.map(d => {
        const i = datas.indexOf(d), h = hist.get(d);
        const ant = i > 0 ? closes[i - 1] : null;
        const v = h.agora && varDia != null ? varDia : ant ? (h.close / ant - 1) * 100 : null;
        const rp = pmDia[i] ? (h.close / pmDia[i] - 1) * 100 : null;
        return `<tr>
            <td>${dataBR(d).slice(0, 6) + d.slice(2, 4)}${h.agora ? ' <span class="sutil so-larga">(agora)</span>' : ''}</td>
            <td class="num">${num(h.close)}</td>
            <td class="num ${classe(v)}">${v != null ? pct(v) : '—'}</td>
            <td class="num col-opc">${n(h.open)}</td><td class="num col-opc">${n(h.high)}</td><td class="num col-opc">${n(h.low)}</td>
            <td class="num col-opc">${h.vol ? Number(h.vol).toLocaleString('pt-BR') : '—'}</td>
            <td class="num col-opc">${pmDia[i] ? num(pmDia[i]) : '—'}</td>
            <td class="num ${classe(rp)}">${rp != null ? pct(rp) : '—'}</td>
        </tr>`;
    }).join('') || '<tr><td colspan="9" class="vazio">Sem fechamentos.</td></tr>';
    $('det-fech-info').textContent = datas.length ? `${datas.length} pregões` : '';
    $('btn-fech-todos').classList.toggle('oculto', desc.length <= 20);
    $('btn-fech-todos').textContent = detFechTodos ? 'Mostrar só os 20 últimos' : `Mostrar todos (${desc.length})`;
}

function opcoesLinha(fmtEixo, rotulosLongos, fmtDica = fmtEixo, legenda = true) {
    return {
        responsive: true, maintainAspectRatio: false, spanGaps: true,
        interaction: { mode: 'index', intersect: false },
        plugins: {
            legend: { display: legenda, labels: { color: TC.sutil2, boxWidth: 12, boxHeight: 3 } },
            tooltip: { backgroundColor: TC.topo, borderColor: TC.bordaForte, titleColor: TC.texto, bodyColor: TC.texto, borderWidth: 1, padding: 10, callbacks: {
                title: (itens) => rotulosLongos[itens[0].dataIndex],
                label: (c) => ` ${c.dataset.label}: ${c.raw == null ? '—' : fmtDica(c.raw)}`
            } }
        },
        scales: {
            x: { ticks: { maxRotation: 0, autoSkipPadding: 16 }, grid: { display: false } },
            y: { ticks: { callback: fmtEixo } }
        }
    };
}

function desenhar(id, config) {
    if (GRAFICOS[id]) GRAFICOS[id].destroy();
    GRAFICOS[id] = new Chart($(id), config);
}

// ====================================================================
// BUSCA DE ATIVO (autocomplete) — usada em Ordens e Proventos
// ====================================================================
function adivinharTipo(ticker, nome = '') {
    const n = nome.toUpperCase();
    if (/\d{2}$/.test(ticker) && /^(3[2-5]|39)$/.test(ticker.slice(-2))) return 'BDR';
    if (/ETF|ÍNDICE|INDICE|ISHARES/.test(n)) return 'ETF';
    if (/FII|FUNDO|IMOBILI/.test(n)) return 'FII';
    if (ticker.endsWith('11') && !n) return 'FII';
    return 'ACAO';
}

async function cadastrarAtivoRapido(ticker) {
    let nome = null, tipo;
    try {   // tenta pegar o nome na brapi (se falhar, cadastra só com o ticker)
        const r = await consultarBrapi(ticker);
        nome = r.longName || r.shortName || null;
    } catch { /* sem token ou ticker inválido */ }
    tipo = adivinharTipo(ticker, nome || '');
    const { data, error } = await sb.from('ativos').insert({ ticker, nome, tipo }).select().single();
    if (error) { alert('Erro ao cadastrar ativo: ' + error.message); return null; }
    DB.ativos.push(data);
    DB.ativos.sort((a, b) => a.ticker.localeCompare(b.ticker));
    renderAtivos();
    return data;
}

function ligarBuscaAtivo(prefixo, aoSelecionar) {
    const input = $(prefixo + '-ativo-busca');
    const oculto = $(prefixo + '-ativo');
    const caixa = input.parentElement.querySelector('.sugestoes');
    let itens = [], sel = -1;

    const fechar = () => { caixa.classList.add('oculto'); sel = -1; };
    const escolher = async (item) => {
        let a = item.ativo;
        if (item.novo) {
            caixa.innerHTML = '<div>Cadastrando…</div>';
            a = await cadastrarAtivoRapido(item.novo);
            if (!a) return;
        }
        oculto.value = a.id;
        input.value = a.ticker + (a.nome ? ' — ' + a.nome : '');
        fechar();
        aoSelecionar && aoSelecionar(a);
    };
    const desenharLista = () => {
        caixa.innerHTML = itens.map((it, i) => it.novo
            ? `<div class="novo ${i === sel ? 'sel' : ''}" data-i="${i}">+ Cadastrar <strong>${esc(it.novo)}</strong> como novo ativo</div>`
            : `<div class="${i === sel ? 'sel' : ''}" data-i="${i}"><strong>${esc(it.ativo.ticker)}</strong><small>${esc(it.ativo.nome || TIPOS_ATIVO[it.ativo.tipo])}</small></div>`
        ).join('');
        caixa.classList.toggle('oculto', !itens.length);
    };
    const filtrar = () => {
        const termo = input.value.trim().toUpperCase();
        const t = normTicker(termo.split(' — ')[0]);
        if (!termo) { itens = DB.ativos.slice(0, 12).map(ativo => ({ ativo })); sel = -1; desenharLista(); return; }
        const comeca = DB.ativos.filter(a => a.ticker.startsWith(t));
        const contem = DB.ativos.filter(a => !a.ticker.startsWith(t) &&
            (a.ticker.includes(t) || (a.nome || '').toUpperCase().includes(termo)));
        itens = [...comeca, ...contem].slice(0, 12).map(ativo => ({ ativo }));
        if (/^[A-Z0-9]{4,12}$/.test(t) && !DB.ativos.some(a => a.ticker === t)) itens.push({ novo: t });
        sel = itens.length ? 0 : -1;
        desenharLista();
    };

    input.addEventListener('input', () => { oculto.value = ''; filtrar(); });
    input.addEventListener('focus', filtrar);
    input.addEventListener('keydown', (e) => {
        if (caixa.classList.contains('oculto')) return;
        if (e.key === 'ArrowDown') { sel = Math.min(sel + 1, itens.length - 1); desenharLista(); e.preventDefault(); }
        else if (e.key === 'ArrowUp') { sel = Math.max(sel - 1, 0); desenharLista(); e.preventDefault(); }
        else if (e.key === 'Enter' && sel >= 0) { e.preventDefault(); escolher(itens[sel]); }
        else if (e.key === 'Escape') fechar();
    });
    caixa.addEventListener('mousedown', (e) => {   // mousedown: acontece antes do blur
        const d = e.target.closest('[data-i]');
        if (d) { e.preventDefault(); escolher(itens[Number(d.dataset.i)]); }
    });
    input.addEventListener('blur', () => setTimeout(() => {
        fechar();
        if (!oculto.value) {   // digitou o ticker exato e saiu do campo: seleciona sozinho
            const t = normTicker(input.value.split(' — ')[0]);
            const a = DB.ativos.find(x => x.ticker === t);
            if (a) escolher({ ativo: a });
        }
    }, 150));

    return {
        definir: (ativoId) => {
            const a = ativoDe(ativoId);
            oculto.value = a ? a.id : '';
            input.value = a ? a.ticker + (a.nome ? ' — ' + a.nome : '') : '';
        },
        limpar: () => { oculto.value = ''; input.value = ''; }
    };
}

const buscaOrdem = ligarBuscaAtivo('ordem', () => { atualizarInfoOrdem(); $('ordem-qtd').focus(); });
const buscaProvento = ligarBuscaAtivo('provento', () => $('provento-valor').focus());

// ====================================================================
// TELA: ORDENS
// ====================================================================
['ordem-qtd', 'ordem-preco', 'ordem-taxas', 'ordem-tipo'].forEach(id => $(id).addEventListener('input', atualizarTotalOrdem));
['ordem-carteira', 'ordem-data', 'ordem-tipo'].forEach(id => $(id).addEventListener('change', atualizarInfoOrdem));
$('filtro-carteira-ordens').addEventListener('change', renderOrdens);
$('filtro-ativo-ordens').addEventListener('input', renderOrdens);

function atualizarTotalOrdem() {
    const q = Number($('ordem-qtd').value || 0), p = Number($('ordem-preco').value || 0), tx = Number($('ordem-taxas').value || 0);
    const total = $('ordem-tipo').value === 'C' ? q * p + tx : q * p - tx;
    $('ordem-total').value = q && p ? brl.format(total) : '';
}

function atualizarInfoOrdem() {
    const cid = $('ordem-carteira').value, aid = $('ordem-ativo').value;
    if (!cid || !aid) { $('ordem-info').textContent = ''; return; }
    const pos = calcularPosicoes($('ordem-data').value || null, $('ordem-id').value || null).get(cid + '|' + aid);
    const a = ativoDe(aid);
    const cot = COTACOES[normTicker(a?.ticker)];
    const partes = [];
    partes.push(pos && pos.qtd > 0
        ? `Posição nesta carteira na data: ${qtdFmt(pos.qtd)} · PM ${brl.format(pos.pm)}`
        : 'Sem posição deste ativo nesta carteira na data.');
    if (cot) partes.push(`Cotação atual ${brl.format(cot.preco)}`);
    $('ordem-info').textContent = partes.join(' · ');
    if (!$('ordem-preco').value && cot && !$('ordem-id').value) { $('ordem-preco').value = cot.preco; atualizarTotalOrdem(); }
}

function renderOrdens() {
    const fc = $('filtro-carteira-ordens').value;
    const fa = normTicker($('filtro-ativo-ordens').value);
    const lista = [...DB.ordens].reverse().filter(o =>
        (!fc || o.carteira_id === fc) && (!fa || (ativoDe(o.ativo_id)?.ticker || '').includes(fa)));
    $('tb-ordens').innerHTML = lista.map(o => {
        const a = ativoDe(o.ativo_id);
        const bruto = Number(o.quantidade) * Number(o.preco), tx = Number(o.taxas || 0);
        const total = o.tipo === 'C' ? bruto + tx : bruto - tx;
        return `<tr>
            <td>${dataBR(o.data_ordem)}</td><td>${esc(carteiraDe(o.carteira_id)?.nome)}</td>
            <td><strong>${esc(a?.ticker)}</strong></td>
            <td class="${o.tipo === 'C' ? 'lucro' : 'prejuizo'}">${o.tipo === 'C' ? 'Compra' : 'Venda'}</td>
            <td class="num">${qtdFmt(o.quantidade)}</td><td class="num">${brl.format(o.preco)}</td>
            <td class="num">${brl.format(tx)}</td><td class="num">${brl.format(total)}</td>
            ${botoes('ordens', o.id)}
        </tr>`;
    }).join('') || '<tr><td colspan="9" class="vazio">Nenhuma ordem.</td></tr>';
}

// ====================================================================
// TELA: PROVENTOS
// ====================================================================
function renderProventos() {
    const nomes = { DIVIDENDO: 'Dividendo', JCP: 'JCP', RENDIMENTO: 'Rendimento' };
    $('tb-proventos').innerHTML = DB.dividendos.map(d => `<tr>
        <td>${dataBR(d.data_pagamento)}</td><td>${esc(carteiraDe(d.carteira_id)?.nome)}</td>
        <td><strong>${esc(ativoDe(d.ativo_id)?.ticker)}</strong></td><td>${nomes[d.tipo] || d.tipo}</td>
        <td class="num lucro">${brl.format(d.valor_total)}</td>${botoes('dividendos', d.id)}
    </tr>`).join('') || '<tr><td colspan="6" class="vazio">Nenhum provento lançado.</td></tr>';
}

// ====================================================================
// TELAS: ATIVOS e CARTEIRAS
// ====================================================================
function renderAtivos() {
    const nOrdens = {};
    for (const o of DB.ordens) nOrdens[o.ativo_id] = (nOrdens[o.ativo_id] || 0) + 1;
    $('tb-ativos').innerHTML = DB.ativos.map(a => {
        const cot = COTACOES[a.ticker];
        return `<tr>
            <td><strong>${esc(a.ticker)}</strong></td><td>${esc(a.nome)}</td><td>${TIPOS_ATIVO[a.tipo] || a.tipo}</td>
            <td class="num">${cot ? brl.format(cot.preco) : '—'}</td><td class="num">${nOrdens[a.id] || 0}</td>
            ${botoes('ativos', a.id)}
        </tr>`;
    }).join('') || '<tr><td colspan="6" class="vazio">Nenhum ativo cadastrado.</td></tr>';
}

function renderCarteiras() {
    const pos = [...calcularPosicoes().values()];
    $('tb-carteiras').innerHTML = DB.carteiras.map(c => {
        const minhas = pos.filter(p => p.carteira_id === c.id && p.qtd > 0);
        const patrimonio = minhas.reduce((s, p) => s + p.qtd * (COTACOES[normTicker(ativoDe(p.ativo_id)?.ticker)]?.preco ?? p.pm), 0);
        const nFech = DB.fechamentos.filter(f => f.carteira_id === c.id).length;
        return `<tr>
            <td><strong>${esc(c.nome)}</strong></td><td>${esc(c.descricao)}</td>
            <td class="num">${minhas.length}</td><td class="num">${brl.format(patrimonio)}</td><td class="num">${nFech}</td>
            ${botoes('carteiras', c.id)}
        </tr>`;
    }).join('') || '<tr><td colspan="6" class="vazio">Nenhuma carteira.</td></tr>';
}

$('btn-buscar-nome').addEventListener('click', async () => {
    const t = normTicker($('ativo-ticker').value);
    if (!t) { alert('Informe o ticker.'); return; }
    $('btn-buscar-nome').disabled = true;
    try {
        const r = await consultarBrapi(t);
        $('ativo-nome').value = r.longName || r.shortName || '';
        $('ativo-tipo').value = adivinharTipo(t, $('ativo-nome').value);
    } catch (err) {
        alert('Não encontrei na brapi: ' + err.message + (lerLocal(CHAVE_TOKEN, '') ? '' : '\n(Sem token só funcionam PETR4, VALE3, MGLU3 e ITUB4.)'));
    } finally {
        $('btn-buscar-nome').disabled = false;
    }
});

// ====================================================================
// SELECTS DE CARTEIRA
// ====================================================================
function preencherSelects() {
    desenharFiltroCarteira();
    const op = DB.carteiras.map(c => `<option value="${c.id}">${esc(c.nome)}</option>`).join('');
    document.querySelectorAll('.sel-carteira-todas').forEach(s => {
        const v = s.value;
        s.innerHTML = '<option value="">Todas</option>' + op;
        s.value = DB.carteiras.some(c => c.id === v) ? v : '';
    });
    document.querySelectorAll('.sel-carteira').forEach(s => {
        const v = s.value;
        s.innerHTML = op;
        if (DB.carteiras.some(c => c.id === v)) s.value = v;
    });
    if (!$('ordem-data').value) $('ordem-data').value = hojeSP();
    if (!$('provento-data').value) $('provento-data').value = hojeSP();
}

// ====================================================================
// FORMULÁRIOS (inserir / editar)
// ====================================================================
const MSG_ERRO = {
    '23505': 'já existe um registro com esse nome/ticker.',
    '23503': 'este registro está em uso (ex.: ativo com ordens ou proventos). Exclua os lançamentos dele antes.'
};
const traduzErro = (e) => MSG_ERRO[e.code] || e.message;

const FORMS = {
    ativo: {
        tabela: 'ativos', novo: 'Novo ativo', editando: 'Editando ativo',
        ler: () => ({ ticker: normTicker($('ativo-ticker').value), nome: $('ativo-nome').value.trim() || null, tipo: $('ativo-tipo').value }),
        preencher: (r) => { $('ativo-ticker').value = r.ticker; $('ativo-nome').value = r.nome || ''; $('ativo-tipo').value = r.tipo; },
        limpar: () => { $('ativo-ticker').value = ''; $('ativo-nome').value = ''; $('ativo-tipo').value = 'ACAO'; }
    },
    carteira: {
        tabela: 'carteiras', novo: 'Nova carteira', editando: 'Editando carteira',
        ler: () => ({ nome: $('carteira-nome').value.trim(), descricao: $('carteira-descricao').value.trim() || null }),
        preencher: (r) => { $('carteira-nome').value = r.nome; $('carteira-descricao').value = r.descricao || ''; },
        limpar: () => { $('carteira-nome').value = ''; $('carteira-descricao').value = ''; }
    },
    ordem: {
        tabela: 'ordens', novo: 'Nova ordem', editando: 'Editando ordem',
        ler: () => ({
            carteira_id: $('ordem-carteira').value, ativo_id: $('ordem-ativo').value, tipo: $('ordem-tipo').value,
            data_ordem: $('ordem-data').value, quantidade: Number($('ordem-qtd').value),
            preco: Number($('ordem-preco').value), taxas: Number($('ordem-taxas').value || 0)
        }),
        preencher: (r) => {
            $('ordem-carteira').value = r.carteira_id; buscaOrdem.definir(r.ativo_id); $('ordem-tipo').value = r.tipo;
            $('ordem-data').value = r.data_ordem; $('ordem-qtd').value = r.quantidade;
            $('ordem-preco').value = r.preco; $('ordem-taxas').value = r.taxas;
            atualizarTotalOrdem(); atualizarInfoOrdem();
        },
        limpar: () => {   // mantém carteira e data para lançar várias ordens seguidas
            buscaOrdem.limpar(); $('ordem-qtd').value = ''; $('ordem-preco').value = ''; $('ordem-taxas').value = 0;
            $('ordem-total').value = ''; $('ordem-info').textContent = '';
        }
    },
    provento: {
        tabela: 'dividendos', novo: 'Novo provento', editando: 'Editando provento',
        ler: () => ({
            carteira_id: $('provento-carteira').value, ativo_id: $('provento-ativo').value, tipo: $('provento-tipo').value,
            data_pagamento: $('provento-data').value, valor_total: Number($('provento-valor').value)
        }),
        preencher: (r) => {
            $('provento-carteira').value = r.carteira_id; buscaProvento.definir(r.ativo_id); $('provento-tipo').value = r.tipo;
            $('provento-data').value = r.data_pagamento; $('provento-valor').value = r.valor_total;
        },
        limpar: () => { buscaProvento.limpar(); $('provento-valor').value = ''; }
    }
};

function cancelarEdicao(nome) {
    $(nome + '-id').value = '';
    $('titulo-form-' + nome).textContent = FORMS[nome].novo;
    FORMS[nome].limpar();
}

for (const nome of Object.keys(FORMS)) {
    $('form-' + nome).addEventListener('submit', async (e) => {
        e.preventDefault();
        const f = FORMS[nome];
        const dados = f.ler();
        const id = $(nome + '-id').value || null;

        if ((nome === 'ordem' || nome === 'provento')) {
            if (!dados.carteira_id) { alert('Cadastre antes uma carteira.'); return; }
            if (!dados.ativo_id) { alert('Selecione o ativo na lista (ou use "+ Cadastrar").'); $(nome + '-ativo-busca').focus(); return; }
        }
        if (nome === 'ordem' && dados.tipo === 'V') {
            const p = calcularPosicoes(dados.data_ordem, id).get(dados.carteira_id + '|' + dados.ativo_id);
            if (!p || dados.quantidade > p.qtd + 1e-9) {
                alert(`Venda de ${qtdFmt(dados.quantidade)} é maior que a posição desta carteira em ${dataBR(dados.data_ordem)} ` +
                      `(${qtdFmt(p?.qtd || 0)}).\nConfira a carteira, a data ou lance antes a compra.`);
                return;
            }
        }

        const { error } = id ? await sb.from(f.tabela).update(dados).eq('id', id) : await sb.from(f.tabela).insert(dados);
        if (error) { alert('Erro ao salvar: ' + traduzErro(error)); return; }
        cancelarEdicao(nome);
        await recarregarTudo(false);
        if (nome === 'ordem') $('ordem-ativo-busca').focus();
    });
}
document.querySelectorAll('[data-cancelar]').forEach(b => b.addEventListener('click', () => cancelarEdicao(b.dataset.cancelar)));

// ---------- editar / excluir (botões nas tabelas) ----------
const TABELA_FORM = { ativos: 'ativo', carteiras: 'carteira', ordens: 'ordem', dividendos: 'provento' };
const botoes = (tabela, id) =>
    `<td class="num"><button class="btn-mini" data-editar="${tabela}" data-id="${id}">Editar</button>` +
    `<button class="btn-mini perigo" data-excluir="${tabela}" data-id="${id}">Excluir</button></td>`;

document.addEventListener('click', async (e) => {
    const bEd = e.target.closest('[data-editar]');
    const bEx = e.target.closest('[data-excluir]');

    if (bEd) {
        const tabela = bEd.dataset.editar, nome = TABELA_FORM[tabela];
        const reg = DB[tabela].find(r => r.id === bEd.dataset.id);
        if (!reg) return;
        $(nome + '-id').value = reg.id;
        $('titulo-form-' + nome).textContent = FORMS[nome].editando;
        FORMS[nome].preencher(reg);
        $('form-' + nome).scrollIntoView({ behavior: 'smooth' });
    }

    if (bEx) {
        const tabela = bEx.dataset.excluir;
        let msg = 'Excluir este registro?';
        if (tabela === 'carteiras') msg = 'Excluir a carteira apaga TAMBÉM as ordens, proventos e fechamentos dela. Continuar?';
        if (!confirm(msg)) return;
        const { error } = await sb.from(tabela).delete().eq('id', bEx.dataset.id);
        if (error) { alert('Erro ao excluir: ' + traduzErro(error)); return; }
        await recarregarTudo(false);
    }
});

// ====================================================================
// CONFIGURAÇÕES
// ====================================================================
$('cfg-token').value = lerLocal(CHAVE_TOKEN, '');
$('cfg-planilha').value = lerLocal(CHAVE_PLANILHA, '') || APP_CONFIG.PLANILHA_COTACOES || '';
renderStatusPlanilha();
$('form-config').addEventListener('submit', async (e) => {
    e.preventDefault();
    gravarLocal(CHAVE_TOKEN, $('cfg-token').value.trim());
    const pl = $('cfg-planilha').value.trim();
    gravarLocal(CHAVE_PLANILHA, pl === (APP_CONFIG.PLANILHA_COTACOES || '') ? '' : pl);
    statusPlanilha = null;
    gravarLocal(CHAVE_CACHE, {});
    alert('Configurações salvas neste navegador.');
    await recarregarTudo(true);
});
$('btn-limpar-cache').addEventListener('click', () => {
    gravarLocal(CHAVE_CACHE, {});
    alert('Cache limpo. Clique em "Atualizar Cotações".');
});


// ---------- temas: monta o seletor na inicialização ----------
desenharSeletorTemas();

// ====================================================================
// RELATÓRIOS — evolução dos ativos num período
//  Preço numa data = cotação atual (se a data é hoje) ou o último preço gravado
//  nos fechamentos até ela; sem fechamento, o preço da última ordem do ativo.
//  Resultado = valor final + vendas + proventos − valor inicial − compras
//  Rentabilidade = resultado ÷ (valor inicial + compras)
// ====================================================================
let relTipo = 'carteira', relMedida = 'pct', relPreset = 'tudo';
let REL = null;   // último relatório montado (para CSV/impressão)

function primeiraDataOrdens() {
    return DB.ordens.reduce((m, o) => (!m || o.data_ordem < m ? o.data_ordem : m), '') || hojeSP();
}
function fimDoMes(mes) { const [a, m] = mes.split('-').map(Number); return new Date(Date.UTC(a, m, 0)).toISOString().slice(0, 10); }

function aplicarPresetRel(p) {
    relPreset = p;
    const hoje = hojeSP(), mes = hoje.slice(0, 7);
    let de = primeiraDataOrdens(), ate = hoje;
    if (p === 'mes') de = mes + '-01';
    else if (p === 'mesant') { const ant = somaDias(mes + '-01', -1); de = ant.slice(0, 7) + '-01'; ate = ant; }
    else if (p === '3m') de = somaDias(hoje, -90);
    else if (p === '6m') de = somaDias(hoje, -180);
    else if (p === 'ano') de = hoje.slice(0, 4) + '-01-01';
    else if (p === '12m') de = somaDias(hoje, -365);
    $('rel-de').value = de; $('rel-ate').value = ate;
    document.querySelectorAll('[data-rel-periodo]').forEach(b => b.classList.toggle('ativo', b.dataset.relPeriodo === p));
}

function precoEm(t, d) {
    if (d >= hojeSP() && COTACOES[t]?.preco) return COTACOES[t].preco;
    const f = ultimoPrecoConhecido(t, d);
    if (f != null) return f;
    let ult = null;
    for (const o of DB.ordens) {
        if (o.data_ordem > d || normTicker(ativoDe(o.ativo_id)?.ticker) !== t) continue;
        if (!ult || o.data_ordem >= ult.data_ordem) ult = o;
    }
    return ult ? Number(ult.preco) : null;
}

// posição por ativo (somando as carteiras escolhidas) numa data; null = hoje
function posicaoPorAtivo(cids, ate) {
    const out = new Map();
    for (const p of calcularPosicoes(ate).values()) {
        if (!cids.has(p.carteira_id)) continue;
        const o = out.get(p.ativo_id) || { qtd: 0, custo: 0, realizado: 0 };
        o.qtd += p.qtd; o.custo += p.custo; o.realizado += p.realizado;
        out.set(p.ativo_id, o);
    }
    return out;
}

// números de cada ativo entre de e ate (inclusive)
function calcularPeriodoRel(cids, de, ate, filtroAtivo) {
    const antes = somaDias(de, -1);
    const ini = posicaoPorAtivo(cids, antes), fim = posicaoPorAtivo(cids, ate >= hojeSP() ? null : ate);
    const linhas = new Map();
    const pega = (aid) => {
        if (!linhas.has(aid)) linhas.set(aid, { aid, compras: 0, vendas: 0, proventos: 0, qC: 0, qV: 0, nOrdens: 0 });
        return linhas.get(aid);
    };
    for (const o of DB.ordens) {
        if (!cids.has(o.carteira_id) || o.data_ordem < de || o.data_ordem > ate) continue;
        const l = pega(o.ativo_id), q = Number(o.quantidade), v = q * Number(o.preco), tx = Number(o.taxas || 0);
        if (o.tipo === 'C') { l.compras += v + tx; l.qC += q; } else { l.vendas += v - tx; l.qV += q; }
        l.nOrdens++;
    }
    for (const d of DB.dividendos) {
        if (!cids.has(d.carteira_id) || d.data_pagamento < de || d.data_pagamento > ate) continue;
        pega(d.ativo_id).proventos += Number(d.valor_total);
    }
    for (const [aid, p] of ini) if (p.qtd > 0) pega(aid);
    const res = [];
    for (const l of linhas.values()) {
        if (filtroAtivo && l.aid !== filtroAtivo) continue;
        const a = ativoDe(l.aid), t = normTicker(a?.ticker);
        const pi = ini.get(l.aid) || { qtd: 0, custo: 0, realizado: 0 }, pf = fim.get(l.aid) || { qtd: 0, custo: 0, realizado: 0 };
        const precoIni = pi.qtd > 0 ? (precoEm(t, antes) ?? (pi.custo / pi.qtd)) : precoEm(t, antes);
        const precoFim = precoEm(t, ate) ?? (pf.qtd > 0 ? pf.custo / pf.qtd : null);
        const vIni = pi.qtd * (precoIni || 0), vFim = pf.qtd * (precoFim || 0);
        const resultado = vFim + l.vendas + l.proventos - vIni - l.compras;
        const base = vIni + l.compras;
        res.push({
            ...l, ticker: a?.ticker || '?', nome: a?.nome || '',
            qIni: pi.qtd, precoIni, vIni, qFim: pf.qtd, precoFim, vFim,
            pmFim: pf.qtd > 0 ? pf.custo / pf.qtd : null,
            realizado: pf.realizado - pi.realizado,
            resultado, pct: base > 0.005 ? resultado / base * 100 : null,
            varPreco: precoIni && precoFim && (pi.qtd > 0 || pf.qtd > 0) ? (precoFim / precoIni - 1) * 100 : null
        });
    }
    res.sort((x, y) => y.vFim - x.vFim || x.ticker.localeCompare(y.ticker));
    const tot = res.reduce((s, l) => {
        for (const k of ['vIni', 'compras', 'vendas', 'proventos', 'vFim', 'resultado', 'realizado']) s[k] += l[k];
        return s;
    }, { vIni: 0, compras: 0, vendas: 0, proventos: 0, vFim: 0, resultado: 0, realizado: 0 });
    tot.pct = tot.vIni + tot.compras > 0.005 ? tot.resultado / (tot.vIni + tot.compras) * 100 : null;
    return { linhas: res, tot };
}

function lerFiltrosRel() {
    let de = $('rel-de').value || primeiraDataOrdens(), ate = $('rel-ate').value || hojeSP();
    if (ate > hojeSP()) ate = hojeSP();
    if (de > ate) [de, ate] = [ate, de];
    return { cids: cidsEscopo(), de, ate, aid: $('rel-ativo').value || '' };
}

function preencherAtivosRel() {
    const sel = $('rel-ativo'), atual = sel.value;
    const usados = new Set(DB.ordens.map(o => o.ativo_id));
    const lista = DB.ativos.filter(a => usados.has(a.id)).sort((a, b) => a.ticker.localeCompare(b.ticker));
    sel.innerHTML = '<option value="">Todos</option>' + lista.map(a => `<option value="${a.id}">${esc(a.ticker)}</option>`).join('');
    if (lista.some(a => String(a.id) === atual)) sel.value = atual;
}

const vazioRel = (cols, msg) => `<tbody><tr><td colspan="${cols}" class="vazio">${msg}</td></tr></tbody>`;
const celPct = (v) => v == null ? '<span class="sutil">—</span>' : `<span class="${classe(v)}">${pct(v)}</span>`;
const celRs = (v) => `<span class="${classe(v)}">${sinalBrl(v)}</span>`;
const rsOuTraco = (v) => Math.abs(v) > 0.004 ? brl.format(v) : '<span class="sutil">—</span>';

function renderRelatorios() {
    if (abaAtual !== 'relatorios') return;
    preencherAtivosRel();
    if (!$('rel-de').value) aplicarPresetRel(relPreset);
    const F = lerFiltrosRel();
    const nomeCart = filtroCarteira ? carteiraDe(filtroCarteira)?.nome : 'Todas as carteiras';
    const nomeAtivo = F.aid ? ativoDe(Number(F.aid) || F.aid)?.ticker : '';
    $('rel-sub').textContent = `${nomeCart}${nomeAtivo && relTipo !== 'carteira' ? ' · ' + nomeAtivo : ''} · ${dataBR(F.de)} a ${dataBR(F.ate)}` +
        ` · gerado em ${new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' })}`;
    $('rel-medida').classList.toggle('oculto', relTipo !== 'mensal');
    document.querySelectorAll('[data-rel-tipo]').forEach(b => b.classList.toggle('ativo', b.dataset.relTipo === relTipo));
    document.querySelectorAll('[data-rel-medida]').forEach(b => b.classList.toggle('ativo', b.dataset.relMedida === relMedida));
    const aid = F.aid ? (DB.ativos.find(a => String(a.id) === F.aid)?.id ?? F.aid) : '';
    limparGraficosRel();
    $('rel-ativo').closest('label').classList.toggle('oculto', relTipo === 'carteira');
    if (relTipo === 'carteira') relCarteira(F);
    else if (relTipo === 'resumo') relResumo(F, aid);
    else if (relTipo === 'mensal') relMensal(F, aid);
    else relExtrato(F, aid);
}

function relResumo(F, aid) {
    $('rel-titulo').textContent = 'Resumo por ativo';
    const R = calcularPeriodoRel(F.cids, F.de, F.ate, aid);
    const T = R.tot;
    $('rel-kpis').innerHTML = [
        ['Valor no início', brl.format(T.vIni)], ['Compras', brl.format(T.compras)], ['Vendas', brl.format(T.vendas)],
        ['Proventos', brl.format(T.proventos)], ['Valor no fim', brl.format(T.vFim)],
        ['Resultado', `<span class="${classe(T.resultado)}">${sinalBrl(T.resultado)}</span>`],
        ['Rentabilidade', celPct(T.pct)]
    ].map(([r, v]) => `<div><span>${r}</span><strong>${v}</strong></div>`).join('');
    const cab = ['Ativo', 'Qtd início', 'Preço início', 'Valor início', 'Compras', 'Vendas', 'Proventos', 'Qtd fim', 'Preço fim', 'Valor fim', 'Resultado', 'Rentab. %', 'Var. cotação %', 'Lucro realizado'];
    REL = {
        nome: 'resumo_por_ativo', cab,
        linhas: R.linhas.map(l => [l.ticker, l.qIni, l.precoIni, l.vIni, l.compras, l.vendas, l.proventos, l.qFim, l.precoFim, l.vFim, l.resultado, l.pct, l.varPreco, l.realizado]),
        total: ['Total', '', '', T.vIni, T.compras, T.vendas, T.proventos, '', '', T.vFim, T.resultado, T.pct, '', T.realizado]
    };
    if (!R.linhas.length) { $('rel-tabela').innerHTML = vazioRel(cab.length, 'Nenhum ativo com posição ou movimentação no período.'); $('rel-cards').innerHTML = ''; $('rel-nota').textContent = ''; return; }
    $('rel-tabela').innerHTML = `<thead><tr>${cab.map((c, i) => `<th class="${i ? 'num' : ''}">${c}</th>`).join('')}</tr></thead><tbody>` +
        R.linhas.map(l => `<tr class="${l.qFim > 0 ? '' : 'zerada-leve'}">
            <td><a href="#" data-ver-ativo="${l.aid}" class="link-ativo">${esc(l.ticker)}</a></td>
            <td class="num">${l.qIni ? qtdFmt(l.qIni) : '<span class="sutil">—</span>'}</td>
            <td class="num">${l.precoIni != null && l.qIni ? num(l.precoIni) : '<span class="sutil">—</span>'}</td>
            <td class="num">${rsOuTraco(l.vIni)}</td>
            <td class="num">${rsOuTraco(l.compras)}</td>
            <td class="num">${rsOuTraco(l.vendas)}</td>
            <td class="num">${rsOuTraco(l.proventos)}</td>
            <td class="num">${l.qFim ? qtdFmt(l.qFim) : '<span class="sutil">zerado</span>'}</td>
            <td class="num">${l.precoFim != null ? num(l.precoFim) : '—'}</td>
            <td class="num">${rsOuTraco(l.vFim)}</td>
            <td class="num">${celRs(l.resultado)}</td>
            <td class="num">${celPct(l.pct)}</td>
            <td class="num">${celPct(l.varPreco)}</td>
            <td class="num">${Math.abs(l.realizado) > 0.004 ? celRs(l.realizado) : '<span class="sutil">—</span>'}</td>
        </tr>`).join('') + `</tbody><tfoot><tr><td>Total</td><td></td><td></td>
            <td class="num">${brl.format(T.vIni)}</td><td class="num">${brl.format(T.compras)}</td><td class="num">${brl.format(T.vendas)}</td>
            <td class="num">${brl.format(T.proventos)}</td><td></td><td></td><td class="num">${brl.format(T.vFim)}</td>
            <td class="num">${celRs(T.resultado)}</td><td class="num">${celPct(T.pct)}</td><td></td>
            <td class="num">${Math.abs(T.realizado) > 0.004 ? celRs(T.realizado) : '—'}</td></tr></tfoot>`;
    $('rel-cards').innerHTML = R.linhas.map(l => `
        <div class="rel-card">
            <div class="rel-card-topo"><strong>${esc(l.ticker)}</strong><span class="${classe(l.resultado)}">${sinalBrl(l.resultado)} · ${l.pct != null ? pct(l.pct) : '—'}</span></div>
            <dl>
                <dt>Início</dt><dd>${l.qIni ? qtdFmt(l.qIni) + ' × ' + num(l.precoIni) + ' = ' + brl.format(l.vIni) : '—'}</dd>
                <dt>Fim</dt><dd>${l.qFim ? qtdFmt(l.qFim) + ' × ' + num(l.precoFim) + ' = ' + brl.format(l.vFim) : 'zerado'}</dd>
                ${l.compras ? `<dt>Compras</dt><dd>${brl.format(l.compras)}</dd>` : ''}
                ${l.vendas ? `<dt>Vendas</dt><dd>${brl.format(l.vendas)}${Math.abs(l.realizado) > 0.004 ? ` · lucro ${sinalBrl(l.realizado)}` : ''}</dd>` : ''}
                ${l.proventos ? `<dt>Proventos</dt><dd>${brl.format(l.proventos)}</dd>` : ''}
                ${l.varPreco != null ? `<dt>Var. cotação</dt><dd class="${classe(l.varPreco)}">${pct(l.varPreco)}</dd>` : ''}
            </dl>
        </div>`).join('');
    const P = paletaRel();
    graficosRel([['rel-g1', 'Resultado por ativo no período', 'baixo'], ['rel-g2', 'Composição no fim do período', 'baixo']]);
    desenhar('rel-g1', { type: 'bar',
        data: { labels: R.linhas.map(l => l.ticker), datasets: [{ data: R.linhas.map(l => +l.resultado.toFixed(2)),
            backgroundColor: R.linhas.map(l => l.resultado >= 0 ? P.alta : P.baixa), borderRadius: 4, maxBarThickness: 26 }] },
        options: baseOpcoesRel(P, { indexAxis: 'y', fmtX: v => brlCurto(v), dica: (c) => ` ${sinalBrl(c.raw)} · ${R.linhas[c.dataIndex].pct != null ? pct(R.linhas[c.dataIndex].pct) : '—'}` }) });
    const comp = R.linhas.filter(l => l.vFim > 0.004);
    desenharRosca('rel-g2', comp.map(l => l.ticker), comp.map(l => l.vFim), P);
    $('rel-nota').textContent = 'Resultado = valor no fim + vendas + proventos − valor no início − compras. Rentabilidade = resultado ÷ (valor no início + compras). ' +
        'Preços: cotação atual para hoje e o fechamento gravado mais próximo para datas passadas; antes do primeiro fechamento, o preço da última ordem.';
}

function relMensal(F, aid) {
    $('rel-titulo').textContent = relMedida === 'pct' ? 'Rentabilidade mês a mês por ativo' : 'Resultado mês a mês por ativo (R$)';
    const meses = [];
    for (let m = F.de.slice(0, 7); m <= F.ate.slice(0, 7); m = somaDias(fimDoMes(m), 1).slice(0, 7)) meses.push(m);
    const porMes = meses.map(m => {
        const de = m + '-01' < F.de ? F.de : m + '-01', ate = fimDoMes(m) > F.ate ? F.ate : fimDoMes(m);
        return calcularPeriodoRel(F.cids, de, ate, aid);
    });
    const geral = calcularPeriodoRel(F.cids, F.de, F.ate, aid);
    const ativos = geral.linhas.map(l => ({ aid: l.aid, ticker: l.ticker }));
    const valor = (R, a) => { const l = R.linhas.find(x => x.aid === a); return l ? (relMedida === 'pct' ? l.pct : l.resultado) : null; };
    const fmt = (v) => v == null ? '<span class="sutil">—</span>' : relMedida === 'pct' ? celPct(v) : celRs(v);
    const tot = (R) => relMedida === 'pct' ? R.tot.pct : R.tot.resultado;
    const T = geral.tot;
    const melhor = porMes.map((R, i) => ({ m: meses[i], v: R.tot.resultado })).sort((a, b) => b.v - a.v);
    $('rel-kpis').innerHTML = [
        ['Resultado no período', celRs(T.resultado)], ['Rentabilidade', celPct(T.pct)],
        ['Meses positivos', `${porMes.filter(R => R.tot.resultado > 0.004).length} de ${meses.length}`],
        ['Melhor mês', melhor.length ? `${rotMes(melhor[0].m)} · ${sinalBrl(melhor[0].v)}` : '—'],
        ['Pior mês', melhor.length ? `${rotMes(melhor.at(-1).m)} · ${sinalBrl(melhor.at(-1).v)}` : '—']
    ].map(([r, v]) => `<div><span>${r}</span><strong>${v}</strong></div>`).join('');
    const cab = ['Ativo', ...meses.map(rotMes), 'Período'];
    const cabCsv = cab.map((c, i) => i ? c + (relMedida === 'pct' ? ' %' : ' R$') : c);
    REL = {
        nome: relMedida === 'pct' ? 'rentabilidade_mensal' : 'resultado_mensal', cab: cabCsv,
        linhas: ativos.map(a => [a.ticker, ...porMes.map(R => valor(R, a.aid)), valor(geral, a.aid)]),
        total: ['Carteira', ...porMes.map(tot), tot(geral)]
    };
    if (!ativos.length) { $('rel-tabela').innerHTML = vazioRel(cab.length, 'Nenhum ativo no período.'); $('rel-cards').innerHTML = ''; $('rel-nota').textContent = ''; return; }
    $('rel-tabela').innerHTML = `<thead><tr>${cab.map((c, i) => `<th class="${i ? 'num' : ''}">${c}</th>`).join('')}</tr></thead><tbody>` +
        ativos.map(a => `<tr><td><a href="#" data-ver-ativo="${a.aid}" class="link-ativo">${esc(a.ticker)}</a></td>${porMes.map(R => `<td class="num">${fmt(valor(R, a.aid))}</td>`).join('')}<td class="num forte">${fmt(valor(geral, a.aid))}</td></tr>`).join('') +
        `</tbody><tfoot><tr><td>Carteira</td>${porMes.map(R => `<td class="num">${fmt(tot(R))}</td>`).join('')}<td class="num">${fmt(tot(geral))}</td></tr></tfoot>`;
    $('rel-cards').innerHTML = '';
    const P = paletaRel();
    graficosRel([['rel-g1', relMedida === 'pct' ? 'Rentabilidade da carteira por mês' : 'Resultado da carteira por mês', 'largo']]);
    const vals = porMes.map(R => { const v = tot(R); return v == null ? null : +v.toFixed(2); });
    desenhar('rel-g1', { type: 'bar',
        data: { labels: meses.map(rotMes), datasets: [{ data: vals, backgroundColor: vals.map(v => (v || 0) >= 0 ? P.alta : P.baixa), borderRadius: 4, maxBarThickness: 40 }] },
        options: baseOpcoesRel(P, { fmtY: relMedida === 'pct' ? (v => num(v, 1) + '%') : brlCurto, dica: (c) => ' ' + (c.raw == null ? '—' : relMedida === 'pct' ? pct(c.raw) : sinalBrl(c.raw)) }) });
    $('rel-nota').textContent = (relMedida === 'pct'
        ? 'Rentabilidade de cada mês = resultado do mês ÷ (valor no início do mês + compras do mês). '
        : 'Resultado de cada mês = valor no fim + vendas + proventos − valor no início − compras. ') +
        'A coluna Período é calculada sobre o período inteiro (não é a soma dos meses). Mês em andamento usa a cotação atual. No celular, arraste a tabela para o lado.';
}

function relExtrato(F, aid) {
    $('rel-titulo').textContent = 'Extrato de movimentações';
    const ev = [];
    for (const o of DB.ordens) if (F.cids.has(o.carteira_id) && (!aid || o.ativo_id === aid)) ev.push({ k: 'o', d: o.data_ordem, o });
    for (const d of DB.dividendos) if (F.cids.has(d.carteira_id) && (!aid || d.ativo_id === aid)) ev.push({ k: 'p', d: d.data_pagamento, o: d });
    ev.sort((a, b) => a.d.localeCompare(b.d) || (a.k === b.k ? 0 : a.k === 'o' ? -1 : 1) || String(a.o.id).localeCompare(String(b.o.id)));
    // percorre tudo (desde o início) para ter qtd/PM corretos; mostra só o período
    const pos = new Map(), linhas = [];
    let nC = 0, nV = 0, totC = 0, totV = 0, totP = 0, totReal = 0;
    for (const e of ev) {
        const o = e.o, chave = o.carteira_id + '|' + o.ativo_id;
        const p = pos.get(chave) || { qtd: 0, custo: 0, pm: 0 };
        let linha;
        if (e.k === 'o') {
            const q = Number(o.quantidade), pr = Number(o.preco), tx = Number(o.taxas || 0);
            let real = null;
            if (o.tipo === 'C') { p.custo += q * pr + tx; p.qtd += q; p.pm = p.custo / p.qtd; }
            else { real = q * (pr - p.pm) - tx; p.qtd -= q; p.custo = p.pm * p.qtd; if (p.qtd <= 1e-9) { p.qtd = 0; p.custo = 0; p.pm = 0; } }
            linha = { d: e.d, cart: carteiraDe(o.carteira_id)?.nome, t: ativoDe(o.ativo_id)?.ticker, tipo: o.tipo === 'C' ? 'Compra' : 'Venda',
                      q, pr, valor: o.tipo === 'C' ? q * pr + tx : q * pr - tx, tx, qtdApos: p.qtd, pmApos: p.pm, real };
            if (e.d >= F.de && e.d <= F.ate) { if (o.tipo === 'C') { nC++; totC += linha.valor; } else { nV++; totV += linha.valor; totReal += real; } }
        } else {
            linha = { d: e.d, cart: carteiraDe(o.carteira_id)?.nome, t: ativoDe(o.ativo_id)?.ticker, tipo: 'Provento' + (o.tipo ? ' (' + String(o.tipo).toLowerCase() + ')' : ''),
                      q: null, pr: null, valor: Number(o.valor_total), tx: 0, qtdApos: p.qtd, pmApos: p.pm, real: null };
            if (e.d >= F.de && e.d <= F.ate) totP += linha.valor;
        }
        pos.set(chave, p);
        if (e.d >= F.de && e.d <= F.ate) linhas.push(linha);
    }
    $('rel-kpis').innerHTML = [
        ['Compras', `${brl.format(totC)} <small>(${nC})</small>`], ['Vendas', `${brl.format(totV)} <small>(${nV})</small>`],
        ['Proventos', brl.format(totP)], ['Lucro realizado', nV ? celRs(totReal) : '—']
    ].map(([r, v]) => `<div><span>${r}</span><strong>${v}</strong></div>`).join('');
    const cab = ['Data', 'Carteira', 'Ativo', 'Tipo', 'Qtd', 'Preço', 'Taxas', 'Valor', 'Qtd após', 'PM após', 'Lucro realizado'];
    REL = {
        nome: 'extrato_movimentacoes', cab,
        linhas: linhas.map(l => [dataBR(l.d), l.cart, l.t, l.tipo, l.q, l.pr, l.tx, l.valor, l.qtdApos, l.pmApos || null, l.real]),
        total: ['Total', '', '', '', '', '', '', '', '', '', nV ? totReal : '']
    };
    if (!linhas.length) { $('rel-tabela').innerHTML = vazioRel(cab.length, 'Nenhuma movimentação no período.'); $('rel-cards').innerHTML = ''; $('rel-nota').textContent = ''; return; }
    const rows = linhas.map(l => `<tr>
        <td>${dataBR(l.d)}</td><td>${esc(l.cart)}</td><td>${esc(l.t)}</td>
        <td><span class="tag-tipo ${l.tipo === 'Compra' ? 'c' : l.tipo === 'Venda' ? 'v' : 'p'}">${esc(l.tipo)}</span></td>
        <td class="num">${l.q != null ? qtdFmt(l.q) : ''}</td><td class="num">${l.pr != null ? num(l.pr) : ''}</td>
        <td class="num">${l.tx ? num(l.tx) : ''}</td><td class="num">${brl.format(l.valor)}</td>
        <td class="num">${qtdFmt(l.qtdApos)}</td><td class="num">${l.pmApos ? num(l.pmApos) : '—'}</td>
        <td class="num">${l.real != null ? celRs(l.real) : ''}</td></tr>`).join('');
    $('rel-tabela').innerHTML = `<thead><tr>${cab.map((c, i) => `<th class="${i > 3 ? 'num' : ''}">${c}</th>`).join('')}</tr></thead><tbody>${rows}</tbody>` +
        (nV ? `<tfoot><tr><td colspan="10">Lucro realizado no período</td><td class="num">${celRs(totReal)}</td></tr></tfoot>` : '');
    $('rel-cards').innerHTML = linhas.map(l => `
        <div class="rel-card">
            <div class="rel-card-topo"><strong>${esc(l.t)} · ${esc(l.tipo)}</strong><span>${dataBR(l.d)}</span></div>
            <dl>
                ${l.q != null ? `<dt>Qtd × preço</dt><dd>${qtdFmt(l.q)} × ${num(l.pr)}</dd>` : ''}
                <dt>Valor</dt><dd>${brl.format(l.valor)}</dd>
                <dt>Posição após</dt><dd>${qtdFmt(l.qtdApos)}${l.pmApos ? ' · PM ' + num(l.pmApos) : ''}</dd>
                ${l.real != null ? `<dt>Lucro realizado</dt><dd class="${classe(l.real)}">${sinalBrl(l.real)}</dd>` : ''}
                <dt>Carteira</dt><dd>${esc(l.cart)}</dd>
            </dl>
        </div>`).join('');
    const P = paletaRel(), porMesE = new Map();
    for (const l of linhas) {
        const m = l.d.slice(0, 7), x = porMesE.get(m) || { c: 0, v: 0, p: 0 };
        if (l.tipo === 'Compra') x.c += l.valor; else if (l.tipo === 'Venda') x.v += l.valor; else x.p += l.valor;
        porMesE.set(m, x);
    }
    const mesesE = [...porMesE.keys()].sort();
    graficosRel([['rel-g1', 'Movimentações por mês', 'largo']]);
    desenhar('rel-g1', { type: 'bar',
        data: { labels: mesesE.map(rotMes), datasets: [
            { label: 'Compras', data: mesesE.map(m => +porMesE.get(m).c.toFixed(2)), backgroundColor: P.azul, borderRadius: 4, maxBarThickness: 30 },
            { label: 'Vendas', data: mesesE.map(m => +porMesE.get(m).v.toFixed(2)), backgroundColor: P.amarelo, borderRadius: 4, maxBarThickness: 30 },
            { label: 'Proventos', data: mesesE.map(m => +porMesE.get(m).p.toFixed(2)), backgroundColor: P.alta, borderRadius: 4, maxBarThickness: 30 }] },
        options: baseOpcoesRel(P, { legenda: true, fmtY: brlCurto, dica: (c) => ` ${c.dataset.label}: ${brl.format(c.raw)}` }) });
    $('rel-nota').textContent = 'Preço médio pela regra da Receita: venda não altera o PM; posição zerada recomeça o PM. Lucro realizado = qtd × (preço de venda − PM) − taxas.';
}

// ---------- gráficos dos relatórios ----------
let imprimindoRel = false;
function paletaRel() {
    return imprimindoRel
        ? { texto: '#111', sutil: '#555', linha: '#e2e2e2', forte: '#999', alta: '#13804a', baixa: '#c0262d', azul: '#1f5fbf', amarelo: '#c98a00', dica: '#fff',
            cores: ['#1f5fbf', '#13804a', '#c98a00', '#c0262d', '#7b4bb7', '#0f8b8d', '#d9622b', '#5a6b7b', '#b5338a', '#6b8e23'] }
        : { texto: TC.texto, sutil: TC.sutil, linha: TC.linha, forte: TC.bordaForte, alta: TC.alta, baixa: TC.baixa, azul: TC.azul, amarelo: TC.amarelo, dica: TC.topo, cores: CORES };
}
function limparGraficosRel() {
    for (const id of Object.keys(GRAFICOS)) if (id.startsWith('rel-g')) { GRAFICOS[id].destroy(); delete GRAFICOS[id]; }
    $('rel-graficos').innerHTML = '';
}
function graficosRel(lista) {   // [[id, título, 'largo'|'baixo'|'']]
    $('rel-graficos').innerHTML = lista.map(([id, tit, cls]) =>
        `<figure class="rel-graf ${cls || ''}"><figcaption>${tit}</figcaption><div class="canvas-box"><canvas id="${id}" role="img" aria-label="${tit}"></canvas></div></figure>`).join('');
}
function baseOpcoesRel(P, o = {}) {
    const eixo = (fmt) => ({ ticks: { color: P.sutil, maxRotation: 0, autoSkipPadding: 14, ...(fmt ? { callback: (v) => fmt(v) } : {}) }, grid: { color: (c) => c.tick?.value === 0 ? P.forte : P.linha }, border: { color: P.linha } });
    const x = eixo(o.fmtX), y = eixo(o.fmtY);
    if (o.indexAxis === 'y') y.grid = { display: false }; else x.grid = { display: false };
    const sc = { x, y };
    if (o.y2) sc.y2 = { position: 'right', ticks: { color: P.sutil, callback: o.y2 }, grid: { display: false }, border: { color: P.linha } };
    return {
        responsive: true, maintainAspectRatio: false, animation: false, indexAxis: o.indexAxis || 'x',
        interaction: { mode: o.indexAxis === 'y' ? 'nearest' : 'index', intersect: false },
        plugins: {
            legend: { display: !!o.legenda, labels: { color: P.texto, boxWidth: 12, boxHeight: 12, usePointStyle: true } },
            tooltip: { backgroundColor: P.dica, borderColor: P.forte, borderWidth: 1, titleColor: P.texto, bodyColor: P.texto,
                       callbacks: o.dica ? { label: o.dica, ...(o.titulo ? { title: o.titulo } : {}) } : {} }
        },
        scales: sc
    };
}
function desenharRosca(id, rotulos, valores, P) {
    const total = valores.reduce((s, v) => s + v, 0);
    desenhar(id, { type: 'doughnut',
        data: { labels: rotulos, datasets: [{ data: valores.map(v => +v.toFixed(2)), backgroundColor: rotulos.map((_, i) => P.cores[i % P.cores.length]), borderColor: imprimindoRel ? '#fff' : TC.painel, borderWidth: 2 }] },
        options: { responsive: true, maintainAspectRatio: false, animation: false, cutout: '58%',
            plugins: { legend: { position: 'right', labels: { color: P.texto, boxWidth: 12, boxHeight: 12, usePointStyle: true,
                generateLabels: (ch) => ch.data.labels.map((l, i) => ({ text: `${l}  ${num(valores[i] / total * 100, 1)}%`, fillStyle: ch.data.datasets[0].backgroundColor[i], strokeStyle: 'transparent', fontColor: P.texto, index: i, pointStyle: 'circle' })) } },
                tooltip: { backgroundColor: P.dica, borderColor: P.forte, borderWidth: 1, titleColor: P.texto, bodyColor: P.texto,
                    callbacks: { label: (c) => ` ${c.label}: ${brl.format(c.raw)} (${num(c.raw / total * 100, 1)}%)` } } } } });
}
// na impressão, redesenha os gráficos com cores para papel branco
window.addEventListener('beforeprint', () => { if (abaAtual !== 'relatorios') return; imprimindoRel = true; renderRelatorios(); Object.keys(GRAFICOS).filter(k => k.startsWith('rel-g')).forEach(k => GRAFICOS[k].resize()); });
window.addEventListener('afterprint', () => { if (!imprimindoRel) return; imprimindoRel = false; renderRelatorios(); });
if (window.matchMedia) matchMedia('print').addEventListener?.('change', (m) => {
    if (abaAtual !== 'relatorios') return;
    if (m.matches && !imprimindoRel) { imprimindoRel = true; renderRelatorios(); }
    Object.keys(GRAFICOS).filter(k => k.startsWith('rel-g')).forEach(k => GRAFICOS[k].resize());
});

// ---------- relatório da carteira ----------
function numerosCarteiraRel(cids, de, ate) {
    const base = montarBase(cids);
    const serie = montarSerie(cids, base.datas, base.precosPorData, base.posPorData);
    const dr = (d) => d === 'AGORA' ? hojeSP() : d;
    let b = null; const pts = [];
    for (const p of serie) { const d = dr(p.data); if (d < de) { if (p.ativo) b = p; } else if (d <= ate && p.ativo) pts.push({ ...p, dia: d }); }
    const antes = somaDias(de, -1);
    const { aportes, resgates } = fluxoEntre(cids, antes, ate);
    const prov = proventosEntre(cids, antes, ate);
    const ult = pts.at(-1), cotaBase = b ? b.cota : 1;
    const vIni = b ? b.V : 0, vFim = ult ? ult.V : 0;
    const ib = (p) => p ? base.precosPorData.get(p.data)?.[IBOV] ?? null : null;
    const ibI = ib(b) ?? ib(pts[0]), ibF = ib(ult);
    let realizado = 0;
    const pi = posicaoPorAtivo(cids, antes), pf = posicaoPorAtivo(cids, ate >= hojeSP() ? null : ate);
    for (const v of pf.values()) realizado += v.realizado;
    for (const v of pi.values()) realizado -= v.realizado;
    // meses dentro do período
    const meses = [], ultimoDoMes = new Map();
    for (const p of pts) ultimoDoMes.set(p.dia.slice(0, 7), p);
    let ant = b;
    for (const [mes, p] of ultimoDoMes) {
        const dIni = ant ? dr(ant.data) : antes;
        const f = fluxoEntre(cids, dIni, p.dia), pr = proventosEntre(cids, dIni, p.dia), v0 = ant ? ant.V : 0;
        const i0 = ib(ant), i1 = ib(p);
        meses.push({ mes, agora: p.data === 'AGORA', vIni: v0, aportes: f.aportes, resgates: f.resgates, prov: pr, vFim: p.V, investido: p.I,
                     resultado: p.V - v0 - f.aportes + f.resgates + pr, rent: (p.cota / (ant ? ant.cota : cotaBase) - 1) * 100,
                     acum: (p.cota / cotaBase - 1) * 100, ibov: i0 && i1 ? (i1 / i0 - 1) * 100 : null });
        ant = p;
    }
    return { base, pts, b, cotaBase, ult, vIni, vFim, aportes, resgates, prov, realizado, meses,
             resultado: vFim - vIni - aportes + resgates + prov,
             rent: ult ? (ult.cota / cotaBase - 1) * 100 : null,
             ibov: ibI && ibF && ult ? (ibF / ibI - 1) * 100 : null, ibI };
}

function relCarteira(F) {
    $('rel-titulo').textContent = 'Carteira — evolução no período';
    const N = numerosCarteiraRel(F.cids, F.de, F.ate);
    const P = paletaRel();
    $('rel-kpis').innerHTML = [
        ['Patrimônio no início', brl.format(N.vIni)], ['Aportes (compras)', brl.format(N.aportes)], ['Resgates (vendas)', brl.format(N.resgates)],
        ['Proventos', brl.format(N.prov)], ['Patrimônio no fim', brl.format(N.vFim)],
        ['Resultado', celRs(N.resultado)], ['Rentabilidade', celPct(N.rent)],
        ['Ibovespa no período', celPct(N.ibov)], ['Lucro realizado', Math.abs(N.realizado) > 0.004 ? celRs(N.realizado) : '—']
    ].map(([r, v]) => `<div><span>${r}</span><strong>${v}</strong></div>`).join('');
    if (!N.pts.length) {
        $('rel-tabela').innerHTML = vazioRel(1, 'Sem fechamentos gravados neste período — a evolução da carteira começa no primeiro fechamento salvo.');
        $('rel-cards').innerHTML = ''; $('rel-nota').textContent = ''; REL = null; return;
    }
    const rot = N.pts.map(p => p.data === 'AGORA' ? 'Agora' : dataBR(p.dia).slice(0, 5));
    const rotLongo = (it) => { const p = N.pts[it[0].dataIndex]; return p.data === 'AGORA' ? 'Agora (cotação atual)' : dataBR(p.dia); };
    graficosRel([['rel-g1', 'Patrimônio × valor investido', ''], ['rel-g2', 'Rentabilidade acumulada × Ibovespa', ''],
                 ['rel-g3', 'Resultado por mês', ''], ['rel-g4', 'Alocação no fim do período', '']]);
    desenhar('rel-g1', { type: 'line',
        data: { labels: rot, datasets: [
            { label: 'Patrimônio', data: N.pts.map(p => +p.V.toFixed(2)), borderColor: P.azul, backgroundColor: hexParaRgba(P.azul, .12), fill: true, borderWidth: 2, pointRadius: 0, tension: .25 },
            { label: 'Investido', data: N.pts.map(p => +p.I.toFixed(2)), borderColor: P.sutil, borderDash: [5, 4], borderWidth: 1.5, pointRadius: 0, stepped: true }] },
        options: baseOpcoesRel(P, { legenda: true, fmtY: brlCurto, titulo: rotLongo, dica: (c) => ` ${c.dataset.label}: ${brl.format(c.raw)}` }) });
    const ibA = N.pts.map(p => { const v = N.base.precosPorData.get(p.data)?.[IBOV]; return v && N.ibI ? +((v / N.ibI - 1) * 100).toFixed(2) : null; });
    desenhar('rel-g2', { type: 'line',
        data: { labels: rot, datasets: [
            { label: 'Carteira', data: N.pts.map(p => +((p.cota / N.cotaBase - 1) * 100).toFixed(2)), borderColor: P.alta, backgroundColor: P.alta, borderWidth: 2, pointRadius: 0, tension: .25 },
            { label: 'Ibovespa', data: ibA, borderColor: P.amarelo, backgroundColor: P.amarelo, borderWidth: 1.5, pointRadius: 0, tension: .25, spanGaps: true }] },
        options: baseOpcoesRel(P, { legenda: true, fmtY: v => num(v, 1) + '%', titulo: rotLongo, dica: (c) => c.raw == null ? null : ` ${c.dataset.label}: ${pct(c.raw)}` }) });
    desenhar('rel-g3', { type: 'bar',
        data: { labels: N.meses.map(m => rotMes(m.mes) + (m.agora ? '*' : '')), datasets: [{ label: 'Resultado', data: N.meses.map(m => +m.resultado.toFixed(2)),
            backgroundColor: N.meses.map(m => m.resultado >= 0 ? P.alta : P.baixa), borderRadius: 4, maxBarThickness: 44 }] },
        options: baseOpcoesRel(P, { fmtY: brlCurto, dica: (c) => { const m = N.meses[c.dataIndex]; return ` ${sinalBrl(m.resultado)} · ${pct(m.rent)}${m.ibov != null ? ' (Ibov ' + pct(m.ibov) + ')' : ''}`; } }) });
    // alocação: posição no último ponto
    const pos = N.base.posPorData.get(N.ult.data), precos = N.base.precosPorData.get(N.ult.data) || {}, aloc = new Map();
    for (const p of pos.values()) {
        if (!F.cids.has(p.carteira_id) || p.qtd <= 0) continue;
        const t = normTicker(ativoDe(p.ativo_id)?.ticker);
        aloc.set(t, (aloc.get(t) || 0) + p.qtd * (precos[t] ?? p.pm));
    }
    const al = [...aloc].sort((a, b) => b[1] - a[1]);
    desenharRosca('rel-g4', al.map(x => x[0]), al.map(x => x[1]), P);

    // tabela mês a mês (+ por carteira quando "Todas")
    const cab = ['Mês', 'Patrimônio início', 'Aportes', 'Resgates', 'Proventos', 'Patrimônio fim', 'Resultado', 'Rentab. mês', 'Acumulada', 'Ibovespa'];
    REL = { nome: 'carteira_evolucao', cab: cab.map(c => /Rentab|Acumulada|Ibovespa/.test(c) ? c + ' %' : c),
        linhas: N.meses.map(m => [rotMes(m.mes) + (m.agora ? ' (até agora)' : ''), m.vIni, m.aportes, m.resgates, m.prov, m.vFim, m.resultado, m.rent, m.acum, m.ibov]),
        total: ['Período', N.vIni, N.aportes, N.resgates, N.prov, N.vFim, N.resultado, N.rent, N.rent, N.ibov] };
    let html = `<thead><tr>${cab.map((c, i) => `<th class="${i ? 'num' : ''}">${c}</th>`).join('')}</tr></thead><tbody>` +
        N.meses.map(m => `<tr><td>${rotMes(m.mes)}${m.agora ? ' <span class="sutil">(até agora)</span>' : ''}</td>
            <td class="num">${brl.format(m.vIni)}</td><td class="num">${rsOuTraco(m.aportes)}</td><td class="num">${rsOuTraco(m.resgates)}</td>
            <td class="num">${rsOuTraco(m.prov)}</td><td class="num">${brl.format(m.vFim)}</td><td class="num">${celRs(m.resultado)}</td>
            <td class="num">${celPct(m.rent)}</td><td class="num">${celPct(m.acum)}</td><td class="num">${celPct(m.ibov)}</td></tr>`).join('') +
        `</tbody><tfoot><tr><td>Período</td><td class="num">${brl.format(N.vIni)}</td><td class="num">${brl.format(N.aportes)}</td><td class="num">${brl.format(N.resgates)}</td>
            <td class="num">${brl.format(N.prov)}</td><td class="num">${brl.format(N.vFim)}</td><td class="num">${celRs(N.resultado)}</td>
            <td class="num">${celPct(N.rent)}</td><td></td><td class="num">${celPct(N.ibov)}</td></tr></tfoot>`;
    let cards = N.meses.map(m => `<div class="rel-card"><div class="rel-card-topo"><strong>${rotMes(m.mes)}${m.agora ? ' (até agora)' : ''}</strong>
        <span class="${classe(m.resultado)}">${sinalBrl(m.resultado)} · ${pct(m.rent)}</span></div><dl>
        <dt>Patrimônio</dt><dd>${brl.format(m.vIni)} → ${brl.format(m.vFim)}</dd>
        ${m.aportes ? `<dt>Aportes</dt><dd>${brl.format(m.aportes)}</dd>` : ''}${m.resgates ? `<dt>Resgates</dt><dd>${brl.format(m.resgates)}</dd>` : ''}
        ${m.prov ? `<dt>Proventos</dt><dd>${brl.format(m.prov)}</dd>` : ''}
        <dt>Acumulada</dt><dd class="${classe(m.acum)}">${pct(m.acum)}</dd>${m.ibov != null ? `<dt>Ibovespa</dt><dd class="${classe(m.ibov)}">${pct(m.ibov)}</dd>` : ''}</dl></div>`).join('');
    if (!filtroCarteira && DB.carteiras.length > 1) {
        const porC = DB.carteiras.map(c => ({ c, n: numerosCarteiraRel(new Set([c.id]), F.de, F.ate) })).filter(x => x.n.pts.length || x.n.aportes);
        if (porC.length) {
            html += `<tbody class="rel-sub-bloco"><tr class="grupo"><td colspan="10">Por carteira</td></tr>` + porC.map(({ c, n }) => `<tr><td>${esc(c.nome)}</td>
                <td class="num">${brl.format(n.vIni)}</td><td class="num">${rsOuTraco(n.aportes)}</td><td class="num">${rsOuTraco(n.resgates)}</td>
                <td class="num">${rsOuTraco(n.prov)}</td><td class="num">${brl.format(n.vFim)}</td><td class="num">${celRs(n.resultado)}</td>
                <td class="num">${celPct(n.rent)}</td><td></td><td></td></tr>`).join('') + '</tbody>';
            cards += `<div class="rel-card-titulo">Por carteira</div>` + porC.map(({ c, n }) => `<div class="rel-card"><div class="rel-card-topo"><strong>${esc(c.nome)}</strong>
                <span class="${classe(n.resultado)}">${sinalBrl(n.resultado)} · ${n.rent != null ? pct(n.rent) : '—'}</span></div><dl>
                <dt>Patrimônio</dt><dd>${brl.format(n.vIni)} → ${brl.format(n.vFim)}</dd></dl></div>`).join('');
            REL.linhas.push([], ['Por carteira'], ...porC.map(({ c, n }) => [c.nome, n.vIni, n.aportes, n.resgates, n.prov, n.vFim, n.resultado, n.rent, '', '']));
        }
    }
    $('rel-tabela').innerHTML = html;
    $('rel-cards').innerHTML = cards;
    $('rel-nota').textContent = 'Rentabilidade pelo método das cotas (o mesmo da tela Evolução): aportes e resgates não contam como ganho. ' +
        'Resultado = patrimônio no fim + resgates + proventos − patrimônio no início − aportes. A evolução usa os fechamentos diários gravados; * = mês em andamento.';
}

function exportarCsvRel() {
    if (!REL) return;
    const cel = (v) => {
        if (v == null || v === '') return '';
        if (typeof v === 'number') return v.toLocaleString('pt-BR', { useGrouping: false, maximumFractionDigits: Number.isInteger(v) ? 0 : 2 });
        const s = String(v);
        return /[;"\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    const F = lerFiltrosRel();
    const linhas = [REL.cab, ...REL.linhas, ...(REL.total ? [REL.total] : [])].map(l => l.map(cel).join(';'));
    const blob = new Blob(['﻿' + linhas.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${REL.nome}_${F.de}_a_${F.ate}.csv`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

document.addEventListener('click', (e) => {
    const t = e.target.closest('[data-rel-tipo]');
    if (t) { relTipo = t.dataset.relTipo; renderRelatorios(); return; }
    const p = e.target.closest('[data-rel-periodo]');
    if (p) { aplicarPresetRel(p.dataset.relPeriodo); renderRelatorios(); return; }
    const m = e.target.closest('[data-rel-medida]');
    if (m) { relMedida = m.dataset.relMedida; renderRelatorios(); return; }
});
['rel-de', 'rel-ate'].forEach(id => $(id).addEventListener('change', () => {
    relPreset = '';
    document.querySelectorAll('[data-rel-periodo]').forEach(b => b.classList.remove('ativo'));
    renderRelatorios();
}));
$('rel-ativo').addEventListener('change', renderRelatorios);
$('rel-csv').addEventListener('click', exportarCsvRel);
$('rel-imprimir').addEventListener('click', () => window.print());
