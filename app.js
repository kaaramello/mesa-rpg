const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
// MongoClient is required lazily in connectMongo() so the Electron build
// (which doesn't have mongodb installed) can still start without MONGODB_URI.

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*', methods: ['GET', 'POST'] },
  maxHttpBufferSize: 10e6,
  transports: ['websocket', 'polling'],
  allowEIO3: true
});

app.use('/static', express.static(path.join(__dirname, 'static')));

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'templates', 'index.html'));
});


app.get('/room/:roomId', (req, res) => {
  let html = fs.readFileSync(path.join(__dirname, 'templates', 'room.html'), 'utf8');
  html = html.replace(/\{\{\s*room_id\s*\}\}/g, req.params.roomId);
  res.send(html);
});

// ===================== PERSISTÊNCIA =====================
const DATA_DIR = path.join(__dirname, 'data');
const SAVE_FILE = path.join(DATA_DIR, 'rooms.json');

let _mongo = null; // coleção do MongoDB, null = usa arquivo local

async function connectMongo() {
  const uri = process.env.MONGODB_URI;
  if (!uri) return;
  try {
    const { MongoClient } = require('mongodb');
    const client = new MongoClient(uri);
    await client.connect();
    _mongo = client.db('mesa_rpg').collection('rooms');
    console.log('MongoDB conectado.');
  } catch (e) {
    console.error('Erro ao conectar MongoDB:', e.message);
  }
}

async function loadRooms() {
  if (_mongo) {
    try {
      const docs = await _mongo.find({}).toArray();
      for (const doc of docs) {
        rooms[doc._id] = {
          players: {},
          offline: {},
          tokens: doc.tokens || {},
          pins: doc.pins || {},
          messages: doc.messages || [],
          map: doc.map || { background: null, grid_size: 50, show_grid: true, width: 3000, height: 2000 },
          notes: doc.notes || '',
          library: doc.library || {},
          presets: doc.presets || {},
          active_template_id: doc.active_template_id || 'terror-sobrenatural'
        };
      }
      console.log(`Salas carregadas do MongoDB: ${docs.map(d => d._id).join(', ') || '(nenhuma)'}`);
      return;
    } catch (e) {
      console.error('Erro ao carregar do MongoDB:', e.message);
    }
  }
  // fallback: arquivo local (Electron)
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    if (!fs.existsSync(SAVE_FILE)) return;
    const saved = JSON.parse(fs.readFileSync(SAVE_FILE, 'utf8'));
    for (const [id, data] of Object.entries(saved)) {
      rooms[id] = {
        players: {},
        offline: {},
        tokens: data.tokens || {},
        pins: data.pins || {},
        messages: data.messages || [],
        map: data.map || { background: null, grid_size: 50, show_grid: true, width: 3000, height: 2000 },
        notes: data.notes || '',
        library: data.library || {},
        presets: data.presets || {},
        active_template_id: data.active_template_id || 'terror-sobrenatural'
      };
    }
    console.log(`Salas carregadas do arquivo: ${Object.keys(saved).join(', ') || '(nenhuma)'}`);
  } catch (e) {
    console.error('Erro ao carregar salas:', e.message);
  }
}

let _saveTimer = null;

async function _flushSave() {
  clearTimeout(_saveTimer);
  _saveTimer = null;
  if (_mongo) {
    for (const [id, room] of Object.entries(rooms)) {
      try {
        await _mongo.updateOne(
          { _id: id },
          { $set: {
            messages: room.messages.slice(-500),
            tokens: room.tokens,
            pins: room.pins,
            map: room.map,
            notes: room.notes,
            library: room.library,
            presets: room.presets,
            active_template_id: room.active_template_id || 'terror-sobrenatural'
          }},
          { upsert: true }
        );
      } catch (e) {
        console.error('Erro ao salvar no MongoDB:', e.message);
      }
    }
    return;
  }
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    const toSave = {};
    for (const [id, room] of Object.entries(rooms)) {
      toSave[id] = {
        messages: room.messages.slice(-500),
        tokens: room.tokens,
        pins: room.pins,
        map: room.map,
        notes: room.notes,
        library: room.library,
        presets: room.presets
      };
    }
    fs.writeFileSync(SAVE_FILE, JSON.stringify(toSave, null, 2), 'utf8');
  } catch (e) {
    console.error('Erro ao salvar no arquivo:', e.message);
  }
}

function saveRooms() {
  clearTimeout(_saveTimer);
  _saveTimer = setTimeout(_flushSave, 2000);
}

// Salva imediatamente antes de encerrar (evita perda de dados no deploy do Render)
async function _shutdown(signal) {
  console.log(`${signal} recebido — salvando dados antes de encerrar...`);
  try { await _flushSave(); console.log('Dados salvos.'); } catch(e) { console.error('Erro ao salvar no shutdown:', e.message); }
  process.exit(0);
}
process.on('SIGTERM', () => _shutdown('SIGTERM'));
process.on('SIGINT',  () => _shutdown('SIGINT'));

// ===================== TEMPLATES DE FICHA =====================
const TEMPLATES_FILE = path.join(DATA_DIR, 'templates.json');

const BUILTIN_TEMPLATES = {
  'terror-sobrenatural': {
    id: 'terror-sobrenatural', name: 'Terror Sobrenatural', builtin: true,
    classes: [
      { id: 'sentitivo', name: 'Sensitivo' }, { id: 'possuido', name: 'Possuído' },
      { id: 'feiticeiro', name: 'Feiticeiro' }, { id: 'santificado', name: 'Santificado' }
    ],
    attrs: [
      { id: 'forca', icon: '👊', name: 'FORÇA', max: 10 },
      { id: 'agilidade', icon: '🏃', name: 'AGILIDADE', max: 10 },
      { id: 'defesa', icon: '🛡️', name: 'DEFESA', max: 10 },
      { id: 'inteligencia', icon: '🧠', name: 'INTELIGÊNCIA', max: 10 },
      { id: 'mental', icon: '🧿', name: 'MENTAL', max: 10 },
      { id: 'labia', icon: '💬', name: 'LÁBIA', max: 10 },
      { id: 'furtividade', icon: '🌑', name: 'FURTIVIDADE', max: 10 }
    ],
    pericias: [
      { id: 'investigacao', icon: '🔍', name: 'INVESTIGAÇÃO', max: 6 },
      { id: 'sobrevivencia', icon: '🎒', name: 'SOBREVIVÊNCIA', max: 6 },
      { id: 'ocultismo', icon: '🔮', name: 'OCULTISMO', max: 6 },
      { id: 'religiao', icon: '✝️', name: 'RELIGIÃO', max: 6 },
      { id: 'intuicao', icon: '👁️', name: 'INTUIÇÃO', max: 6 },
      { id: 'medicina', icon: '🩺', name: 'MEDICINA', max: 6 }
    ],
    resources: [
      { id: 'vida', icon: '❤️', name: 'VIDA', default_max: 60 },
      { id: 'sanidade', icon: '🧠', name: 'SANIDADE', default_max: 50 },
      { id: 'energia', icon: '⚡', name: 'ENERGIA', default_max: 50 }
    ],
    tabs: { perfil: true, status: true, inventario: true, habilidades: true, historia: true, anotacoes: true }
  },
  'generico': {
    id: 'generico', name: 'Genérico (RPG Clássico)', builtin: true,
    classes: [
      { id: 'guerreiro', name: 'Guerreiro' }, { id: 'mago', name: 'Mago' },
      { id: 'ladino', name: 'Ladino' }, { id: 'clerigo', name: 'Clérigo' }
    ],
    attrs: [
      { id: 'forca', icon: '💪', name: 'FORÇA', max: 20 },
      { id: 'destreza', icon: '🏹', name: 'DESTREZA', max: 20 },
      { id: 'constituicao', icon: '🛡️', name: 'CONSTITUIÇÃO', max: 20 },
      { id: 'inteligencia', icon: '📚', name: 'INTELIGÊNCIA', max: 20 },
      { id: 'sabedoria', icon: '🔮', name: 'SABEDORIA', max: 20 },
      { id: 'carisma', icon: '💬', name: 'CARISMA', max: 20 }
    ],
    pericias: [
      { id: 'atletismo', icon: '🏃', name: 'ATLETISMO', max: 10 },
      { id: 'furtividade', icon: '🌑', name: 'FURTIVIDADE', max: 10 },
      { id: 'percepcao', icon: '👁️', name: 'PERCEPÇÃO', max: 10 },
      { id: 'persuasao', icon: '🗣️', name: 'PERSUASÃO', max: 10 },
      { id: 'arcana', icon: '✨', name: 'ARCANA', max: 10 },
      { id: 'medicina', icon: '🩺', name: 'MEDICINA', max: 10 }
    ],
    resources: [
      { id: 'vida', icon: '❤️', name: 'PONTOS DE VIDA', default_max: 100 },
      { id: 'mana', icon: '💧', name: 'MANA', default_max: 50 }
    ],
    tabs: { perfil: true, status: true, inventario: true, habilidades: true, historia: true, anotacoes: true }
  },

  'ordem-paranormal': {
    id: 'ordem-paranormal', name: 'Ordem Paranormal', builtin: true,
    classes: [
      { id: 'combatente',   name: 'Combatente' },
      { id: 'especialista', name: 'Especialista' },
      { id: 'ocultista',    name: 'Ocultista' }
    ],
    attrs: [
      { id: 'agi', icon: '🏃', name: 'AGILIDADE', max: 5 },
      { id: 'for', icon: '👊', name: 'FORÇA',     max: 5 },
      { id: 'int', icon: '🧠', name: 'INTELECTO', max: 5 },
      { id: 'pre', icon: '💬', name: 'PRESENÇA',  max: 5 },
      { id: 'vig', icon: '🛡️', name: 'VIGOR',     max: 5 }
    ],
    pericias: [
      { id: 'acrobacia',    icon: '🤸', name: 'ACROBACIA',    max: 5 },
      { id: 'crime',        icon: '🔓', name: 'CRIME',         max: 5 },
      { id: 'furtividade',  icon: '🌑', name: 'FURTIVIDADE',   max: 5 },
      { id: 'iniciativa',   icon: '⚡', name: 'INICIATIVA',    max: 5 },
      { id: 'pilotagem',    icon: '🚗', name: 'PILOTAGEM',     max: 5 },
      { id: 'pontaria',     icon: '🎯', name: 'PONTARIA',      max: 5 },
      { id: 'reflexos',     icon: '💫', name: 'REFLEXOS',      max: 5 },
      { id: 'atletismo',    icon: '🏋️', name: 'ATLETISMO',     max: 5 },
      { id: 'luta',         icon: '🥊', name: 'LUTA',          max: 5 },
      { id: 'atualidades',  icon: '📰', name: 'ATUALIDADES',   max: 5 },
      { id: 'ciencias',     icon: '🔬', name: 'CIÊNCIAS',      max: 5 },
      { id: 'investigacao', icon: '🔍', name: 'INVESTIGAÇÃO',  max: 5 },
      { id: 'medicina',     icon: '🩺', name: 'MEDICINA',      max: 5 },
      { id: 'ocultismo',    icon: '🔮', name: 'OCULTISMO',     max: 5 },
      { id: 'sobrevivencia',icon: '🌲', name: 'SOBREVIVÊNCIA', max: 5 },
      { id: 'tatica',       icon: '♟️', name: 'TÁTICA',        max: 5 },
      { id: 'tecnologia',   icon: '💻', name: 'TECNOLOGIA',    max: 5 },
      { id: 'adestramento', icon: '🐾', name: 'ADESTRAMENTO',  max: 5 },
      { id: 'artes',        icon: '🎨', name: 'ARTES',         max: 5 },
      { id: 'diplomacia',   icon: '🤝', name: 'DIPLOMACIA',    max: 5 },
      { id: 'enganacao',    icon: '🎭', name: 'ENGANAÇÃO',     max: 5 },
      { id: 'intimidacao',  icon: '😤', name: 'INTIMIDAÇÃO',   max: 5 },
      { id: 'intuicao',     icon: '👁️', name: 'INTUIÇÃO',      max: 5 },
      { id: 'percepcao',    icon: '👀', name: 'PERCEPÇÃO',     max: 5 },
      { id: 'religiao',     icon: '✝️', name: 'RELIGIÃO',      max: 5 },
      { id: 'vontade',      icon: '💪', name: 'VONTADE',       max: 5 },
      { id: 'fortitude',    icon: '🛡️', name: 'FORTITUDE',     max: 5 }
    ],
    resources: [
      { id: 'pv',  icon: '❤️',  name: 'VIDA (PV)',    default_max: 20 },
      { id: 'pe',  icon: '⚡',  name: 'ESFORÇO (PE)', default_max: 10 },
      { id: 'san', icon: '🧠',  name: 'SANIDADE',     default_max: 20 }
    ],
    tabs: { perfil: true, status: true, inventario: true, habilidades: true, historia: true, anotacoes: true }
  },

  'dnd-5e': {
    id: 'dnd-5e', name: 'D&D 5ª Edição', builtin: true,
    classes: [
      { id: 'barbaro',     name: 'Bárbaro' },
      { id: 'bardo',       name: 'Bardo' },
      { id: 'clerico',     name: 'Clérigo' },
      { id: 'druida',      name: 'Druida' },
      { id: 'feiticeiro',  name: 'Feiticeiro' },
      { id: 'guerreiro',   name: 'Guerreiro' },
      { id: 'ladino',      name: 'Ladino' },
      { id: 'mago',        name: 'Mago' },
      { id: 'monge',       name: 'Monge' },
      { id: 'paladino',    name: 'Paladino' },
      { id: 'patrulheiro', name: 'Patrulheiro' },
      { id: 'bruxo',       name: 'Bruxo' }
    ],
    attrs: [
      { id: 'for', icon: '💪', name: 'FORÇA',         max: 20 },
      { id: 'des', icon: '🏃', name: 'DESTREZA',      max: 20 },
      { id: 'con', icon: '🛡️', name: 'CONSTITUIÇÃO',  max: 20 },
      { id: 'int', icon: '🧠', name: 'INTELIGÊNCIA',  max: 20 },
      { id: 'sab', icon: '👁️', name: 'SABEDORIA',     max: 20 },
      { id: 'car', icon: '💬', name: 'CARISMA',       max: 20 }
    ],
    pericias: [
      { id: 'atletismo',      icon: '🏋️', name: 'ATLETISMO',         max: 10 },
      { id: 'acrobacia',      icon: '🤸', name: 'ACROBACIA',          max: 10 },
      { id: 'prestidigitacao',icon: '🃏', name: 'PRESTIDIGITAÇÃO',    max: 10 },
      { id: 'furtividade',    icon: '🌑', name: 'FURTIVIDADE',        max: 10 },
      { id: 'arcanismo',      icon: '✨', name: 'ARCANISMO',          max: 10 },
      { id: 'historia',       icon: '📜', name: 'HISTÓRIA',           max: 10 },
      { id: 'investigacao',   icon: '🔍', name: 'INVESTIGAÇÃO',       max: 10 },
      { id: 'natureza',       icon: '🌿', name: 'NATUREZA',           max: 10 },
      { id: 'religiao',       icon: '✝️', name: 'RELIGIÃO',           max: 10 },
      { id: 'adestramento',   icon: '🐾', name: 'ADEST. DE ANIMAIS',  max: 10 },
      { id: 'intuicao',       icon: '💫', name: 'INTUIÇÃO',           max: 10 },
      { id: 'medicina',       icon: '🩺', name: 'MEDICINA',           max: 10 },
      { id: 'percepcao',      icon: '👀', name: 'PERCEPÇÃO',          max: 10 },
      { id: 'sobrevivencia',  icon: '🌲', name: 'SOBREVIVÊNCIA',      max: 10 },
      { id: 'atuacao',        icon: '🎭', name: 'ATUAÇÃO',            max: 10 },
      { id: 'enganacao',      icon: '🎪', name: 'ENGANAÇÃO',          max: 10 },
      { id: 'intimidacao',    icon: '😤', name: 'INTIMIDAÇÃO',        max: 10 },
      { id: 'persuasao',      icon: '🤝', name: 'PERSUASÃO',          max: 10 }
    ],
    resources: [
      { id: 'pv',  icon: '❤️', name: 'PONTOS DE VIDA',    default_max: 20 },
      { id: 'pvt', icon: '💙', name: 'PV TEMPORÁRIOS',    default_max: 10 },
      { id: 'ca',  icon: '🛡️', name: 'CLASSE DE ARMADURA',default_max: 30 }
    ],
    tabs: { perfil: true, status: true, inventario: true, habilidades: true, historia: true, anotacoes: true }
  },

  'call-of-cthulhu': {
    id: 'call-of-cthulhu', name: 'Call of Cthulhu 7ª Ed.', builtin: true,
    classes: [
      { id: 'antiquario',  name: 'Antiquário' },
      { id: 'artista',     name: 'Artista' },
      { id: 'atleta',      name: 'Atleta' },
      { id: 'cientista',   name: 'Cientista' },
      { id: 'detetive',    name: 'Detetive Particular' },
      { id: 'escritor',    name: 'Escritor' },
      { id: 'jornalista',  name: 'Jornalista' },
      { id: 'medico',      name: 'Médico' },
      { id: 'musico',      name: 'Músico' },
      { id: 'ocultista',   name: 'Ocultista' },
      { id: 'policial',    name: 'Policial' },
      { id: 'professor',   name: 'Professor' },
      { id: 'viajante',    name: 'Viajante' }
    ],
    attrs: [
      { id: 'str', icon: '💪', name: 'FORÇA (STR)',         max: 100 },
      { id: 'con', icon: '🛡️', name: 'CONSTITUIÇÃO (CON)',  max: 100 },
      { id: 'siz', icon: '📏', name: 'TAMANHO (SIZ)',       max: 100 },
      { id: 'dex', icon: '🏃', name: 'DESTREZA (DEX)',      max: 100 },
      { id: 'app', icon: '✨', name: 'APARÊNCIA (APP)',     max: 100 },
      { id: 'int', icon: '🧠', name: 'INTELIGÊNCIA (INT)',  max: 100 },
      { id: 'pow', icon: '🌀', name: 'FORÇA OCULTA (POW)', max: 100 },
      { id: 'edu', icon: '📚', name: 'EDUCAÇÃO (EDU)',      max: 100 }
    ],
    pericias: [
      { id: 'contabilidade',     icon: '📊', name: 'CONTABILIDADE',    max: 100 },
      { id: 'antropologia',      icon: '🗿', name: 'ANTROPOLOGIA',     max: 100 },
      { id: 'arqueologia',       icon: '🏛️', name: 'ARQUEOLOGIA',      max: 100 },
      { id: 'artes',             icon: '🎨', name: 'ARTES E OFÍCIOS',  max: 100 },
      { id: 'charme',            icon: '💝', name: 'CHARME',           max: 100 },
      { id: 'escalar',           icon: '🧗', name: 'ESCALAR',          max: 100 },
      { id: 'cthulhu',           icon: '🐙', name: 'MITOLOGIA CTHULHU',max: 100 },
      { id: 'disfrace',          icon: '🎭', name: 'DISFARCE',         max: 100 },
      { id: 'esquivar',          icon: '💨', name: 'ESQUIVAR',         max: 100 },
      { id: 'dirigir',           icon: '🚗', name: 'DIRIGIR',          max: 100 },
      { id: 'labia',             icon: '🗣️', name: 'LÁBIA',            max: 100 },
      { id: 'lutar',             icon: '🥊', name: 'LUTAR (SOCO)',     max: 100 },
      { id: 'pistola',           icon: '🔫', name: 'ARMA DE FOGO',     max: 100 },
      { id: 'primeiros_socorros',icon: '🩹', name: 'PRIMEIROS SOCORROS',max: 100 },
      { id: 'historia',          icon: '📜', name: 'HISTÓRIA',         max: 100 },
      { id: 'saltar',            icon: '🤸', name: 'SALTAR',           max: 100 },
      { id: 'biblioteca',        icon: '📚', name: 'USO DE BIBLIOTECA',max: 100 },
      { id: 'ouvir',             icon: '👂', name: 'OUVIR',            max: 100 },
      { id: 'ocultismo',         icon: '🔮', name: 'OCULTISMO',        max: 100 },
      { id: 'persuadir',         icon: '🤝', name: 'PERSUADIR',        max: 100 },
      { id: 'psicologia',        icon: '🧠', name: 'PSICOLOGIA',       max: 100 },
      { id: 'ciencias',          icon: '🔬', name: 'CIÊNCIAS',         max: 100 },
      { id: 'localizar',         icon: '👀', name: 'LOCALIZAR',        max: 100 },
      { id: 'furtividade',       icon: '🌑', name: 'FURTIVIDADE',      max: 100 },
      { id: 'nadar',             icon: '🏊', name: 'NADAR',            max: 100 },
      { id: 'rastrear',          icon: '🐾', name: 'RASTREAR',         max: 100 }
    ],
    resources: [
      { id: 'hp',   icon: '❤️', name: 'PONTOS DE VIDA', default_max: 16 },
      { id: 'san',  icon: '🧠', name: 'SANIDADE',       default_max: 60 },
      { id: 'luck', icon: '🍀', name: 'SORTE',          default_max: 60 },
      { id: 'mp',   icon: '✨', name: 'PONTOS DE MAGIA',default_max: 20 }
    ],
    tabs: { perfil: true, status: true, inventario: true, habilidades: true, historia: true, anotacoes: true }
  },

  'vampire-masquerade': {
    id: 'vampire-masquerade', name: 'Vampiro: A Máscara V5', builtin: true,
    classes: [
      { id: 'banu_haqim',  name: 'Banu Haqim' },
      { id: 'brujah',      name: 'Brujah' },
      { id: 'gangrel',     name: 'Gangrel' },
      { id: 'hecata',      name: 'Hecata' },
      { id: 'lasombra',    name: 'Lasombra' },
      { id: 'malkavian',   name: 'Malkavian' },
      { id: 'ministry',    name: 'The Ministry' },
      { id: 'nosferatu',   name: 'Nosferatu' },
      { id: 'ravnos',      name: 'Ravnos' },
      { id: 'salubri',     name: 'Salubri' },
      { id: 'toreador',    name: 'Toreador' },
      { id: 'tremere',     name: 'Tremere' },
      { id: 'tzimisce',    name: 'Tzimisce' },
      { id: 'ventrue',     name: 'Ventrue' },
      { id: 'sangue_fino', name: 'Sangue Fino' }
    ],
    attrs: [
      { id: 'forca',        icon: '💪', name: 'FORÇA',        max: 5 },
      { id: 'destreza',     icon: '🏃', name: 'DESTREZA',     max: 5 },
      { id: 'vigor',        icon: '🛡️', name: 'VIGOR',        max: 5 },
      { id: 'carisma',      icon: '💬', name: 'CARISMA',      max: 5 },
      { id: 'manipulacao',  icon: '🎭', name: 'MANIPULAÇÃO',  max: 5 },
      { id: 'compostura',   icon: '🧊', name: 'COMPOSTURA',   max: 5 },
      { id: 'intel',        icon: '🧠', name: 'INTELIGÊNCIA', max: 5 },
      { id: 'raciocinio',   icon: '⚡', name: 'RACIOCÍNIO',   max: 5 },
      { id: 'determinacao', icon: '🎯', name: 'DETERMINAÇÃO', max: 5 }
    ],
    pericias: [
      { id: 'atletismo',    icon: '🏋️', name: 'ATLETISMO',      max: 5 },
      { id: 'briga',        icon: '🥊', name: 'BRIGA',           max: 5 },
      { id: 'oficios',      icon: '🔧', name: 'OFÍCIOS',         max: 5 },
      { id: 'conducao',     icon: '🚗', name: 'CONDUÇÃO',        max: 5 },
      { id: 'armas_fogo',   icon: '🔫', name: 'ARMAS DE FOGO',  max: 5 },
      { id: 'armas_brancas',icon: '⚔️', name: 'ARMAS BRANCAS',  max: 5 },
      { id: 'furtividade',  icon: '🌑', name: 'FURTIVIDADE',    max: 5 },
      { id: 'sobrevivencia',icon: '🌲', name: 'SOBREVIVÊNCIA',  max: 5 },
      { id: 'animais',      icon: '🐾', name: 'TRATO C/ ANIMAIS',max: 5 },
      { id: 'etiqueta',     icon: '🎩', name: 'ETIQUETA',        max: 5 },
      { id: 'perspicacia',  icon: '👁️', name: 'PERSPICÁCIA',     max: 5 },
      { id: 'intimidacao',  icon: '😤', name: 'INTIMIDAÇÃO',     max: 5 },
      { id: 'lideranca',    icon: '👑', name: 'LIDERANÇA',       max: 5 },
      { id: 'performance',  icon: '🎭', name: 'PERFORMANCE',     max: 5 },
      { id: 'persuasao',    icon: '🤝', name: 'PERSUASÃO',       max: 5 },
      { id: 'malandragem',  icon: '🎲', name: 'MALANDRAGEM',     max: 5 },
      { id: 'subterfugio',  icon: '🎪', name: 'SUBTERFÚGIO',     max: 5 },
      { id: 'academicos',   icon: '📚', name: 'ACADÊMICOS',      max: 5 },
      { id: 'percepcao',    icon: '👀', name: 'PERCEPÇÃO',       max: 5 },
      { id: 'financas',     icon: '💰', name: 'FINANÇAS',        max: 5 },
      { id: 'investigacao', icon: '🔍', name: 'INVESTIGAÇÃO',    max: 5 },
      { id: 'medicina',     icon: '🩺', name: 'MEDICINA',        max: 5 },
      { id: 'ocultismo',    icon: '🔮', name: 'OCULTISMO',       max: 5 },
      { id: 'politica',     icon: '🏛️', name: 'POLÍTICA',        max: 5 },
      { id: 'ciencias',     icon: '🔬', name: 'CIÊNCIAS',        max: 5 },
      { id: 'tecnologia',   icon: '💻', name: 'TECNOLOGIA',      max: 5 }
    ],
    resources: [
      { id: 'saude',     icon: '❤️', name: 'SAÚDE',              default_max: 8 },
      { id: 'vontade',   icon: '💜', name: 'FORÇA DE VONTADE',   default_max: 8 },
      { id: 'fome',      icon: '🩸', name: 'FOME',               default_max: 5 },
      { id: 'humanidade',icon: '✨', name: 'HUMANIDADE',         default_max: 10 },
      { id: 'potencia',  icon: '🔺', name: 'POTÊNCIA DE SANGUE', default_max: 10 }
    ],
    tabs: { perfil: true, status: true, inventario: true, habilidades: true, historia: true, anotacoes: true }
  }
};

let globalTemplates = JSON.parse(JSON.stringify(BUILTIN_TEMPLATES));

async function loadTemplates() {
  if (_mongo) {
    try {
      const doc = await _mongo.findOne({ _id: '__templates__' });
      if (doc && doc.templates) {
        for (const [id, tpl] of Object.entries(doc.templates)) {
          if (!tpl.builtin) globalTemplates[id] = tpl;
        }
      }
    } catch(e) { console.error('Erro ao carregar templates:', e.message); }
    return;
  }
  try {
    if (fs.existsSync(TEMPLATES_FILE)) {
      const saved = JSON.parse(fs.readFileSync(TEMPLATES_FILE, 'utf8'));
      for (const [id, tpl] of Object.entries(saved)) {
        if (!tpl.builtin) globalTemplates[id] = tpl;
      }
    }
  } catch(e) { console.error('Erro ao carregar templates:', e.message); }
}

let _tplSaveTimer = null;
function saveTemplates() {
  clearTimeout(_tplSaveTimer);
  _tplSaveTimer = setTimeout(async () => {
    const toSave = {};
    for (const [id, tpl] of Object.entries(globalTemplates)) {
      if (!tpl.builtin) toSave[id] = tpl;
    }
    if (_mongo) {
      try { await _mongo.updateOne({ _id: '__templates__' }, { $set: { templates: toSave } }, { upsert: true }); } catch(e) { console.error(e.message); }
      return;
    }
    try {
      if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(TEMPLATES_FILE, JSON.stringify(toSave, null, 2), 'utf8');
    } catch(e) { console.error(e.message); }
  }, 1000);
}

// ===================== ESTADO =====================
const rooms = {};

function getRoom(roomId) {
  if (!rooms[roomId]) {
    rooms[roomId] = {
      players: {}, offline: {}, tokens: {}, pins: {}, messages: [],
      map: { background: null, grid_size: 50, show_grid: true, width: 3000, height: 2000 },
      notes: '', library: {}, presets: {},
      active_template_id: 'terror-sobrenatural'
    };
  }
  if (!rooms[roomId].offline) rooms[roomId].offline = {};
  if (!rooms[roomId].presets) rooms[roomId].presets = {};
  if (!rooms[roomId].active_template_id) rooms[roomId].active_template_id = 'terror-sobrenatural';
  return rooms[roomId];
}

function msgId() {
  return crypto.randomBytes(4).toString('hex');
}

// Sussurros só devem ser entregues/reidratados para autor, alvo(s) e GM
function isWhisperVisibleTo(msg, player) {
  if (msg.type !== 'whisper') return true;
  if (!player) return false;
  if (player.is_gm) return true;
  if (player.name === msg.author) return true;
  return !!(msg.target && player.name.toLowerCase() === msg.target.toLowerCase());
}

// Emite um evento sobre uma mensagem (edição/exclusão) só para quem podia ver o sussurro original
function emitToMsgAudience(io, room, roomId, msg, event, payload) {
  if (msg.type !== 'whisper') { io.to(roomId).emit(event, payload); return; }
  for (const [sid, p] of Object.entries(room.players)) {
    if (isWhisperVisibleTo(msg, p)) io.to(sid).emit(event, payload);
  }
}

function broadcastPlayers(roomId, room) {
  const list = {};
  for (const [sid, p] of Object.entries(room.players)) {
    list[sid] = { name: p.name, is_gm: p.is_gm, vitals: p.vitals || {}, level: p.level || 0, bonus_level: p.bonus_level || 0, online: true };
  }
  for (const [token, p] of Object.entries(room.offline || {})) {
    list['off_' + token] = { name: p.name, is_gm: p.is_gm, vitals: p.vitals || {}, level: p.level || 0, bonus_level: p.bonus_level || 0, online: false };
  }
  io.to(roomId).emit('player_list', list);
}

// ===================== SOCKET EVENTS =====================
io.on('connection', (socket) => {

  socket.on('join', (data) => {
    const { room_id, player_name, is_gm, token } = data;
    const playerToken = token || socket.id;
    const room = getRoom(room_id);

    // Remove sessão anterior do mesmo token (reconexão / outra aba)
    for (const [existingSid, p] of Object.entries(room.players)) {
      if (p.token === playerToken && existingSid !== socket.id) {
        io.to(existingSid).emit('kicked', { reason: 'Nova sessão iniciada.' });
        delete room.players[existingSid];
        const s = io.sockets.sockets.get(existingSid);
        if (s) s.disconnect(true);
        break;
      }
    }

    socket.join(room_id);

    // Restaura dados de jogador offline (reconexão sem ter clicado Sair)
    const wasOffline = room.offline[playerToken];
    if (wasOffline) {
      room.players[socket.id] = { ...wasOffline, sid: socket.id, online: true };
      delete room.offline[playerToken];
    } else {
      room.players[socket.id] = {
        name: player_name, is_gm: !!is_gm,
        sid: socket.id, token: playerToken, vitals: {},
        level: 0, bonus_level: 0, online: true
      };
    }
    // Remove entradas offline fantasmas com mesmo nome+papel (sessões antigas com token diferente)
    for (const [tok, offP] of Object.entries(room.offline)) {
      if (offP.name === player_name && offP.is_gm === !!is_gm && tok !== playerToken) {
        delete room.offline[tok];
      }
    }
    const me = room.players[socket.id];

    const visibleTokens = {};
    for (const [id, t] of Object.entries(room.tokens)) {
      if (!t.hidden || me.is_gm) visibleTokens[id] = t;
    }
    const visiblePins = {};
    for (const [id, p] of Object.entries(room.pins)) {
      if (!p.hidden || me.is_gm) visiblePins[id] = p;
    }

    const presetList = Object.values(room.presets).map(p => ({ id: p.id, name: p.name }));
    const activeTemplate = globalTemplates[room.active_template_id] || globalTemplates['terror-sobrenatural'];
    socket.emit('room_state', {
      tokens: visibleTokens,
      pins: visiblePins,
      messages: room.messages.slice(-200).filter(m => isWhisperVisibleTo(m, me)),
      map: room.map,
      notes: room.notes,
      library: room.library,
      presets: presetList,
      template: activeTemplate,
      active_template_id: room.active_template_id || 'terror-sobrenatural',
      all_templates: Object.values(globalTemplates).map(t => ({ id: t.id, name: t.name, builtin: !!t.builtin }))
    });

    broadcastPlayers(room_id, room);

    const msg = { type: 'system', text: `${player_name} entrou na sala.`, id: msgId() };
    room.messages.push(msg);
    io.to(room_id).emit('new_message', msg);
    saveRooms();
  });

  socket.on('leave_room', () => {
    for (const [roomId, room] of Object.entries(rooms)) {
      if (room.players[socket.id]) {
        const p = room.players[socket.id];
        delete room.players[socket.id];
        const msg = { type: 'system', text: `${p.name} saiu da sala.`, id: msgId() };
        room.messages.push(msg);
        io.to(roomId).emit('new_message', msg);
        broadcastPlayers(roomId, room);
        saveRooms();
        break;
      }
    }
    socket.disconnect();
  });

  socket.on('disconnect', () => {
    for (const [roomId, room] of Object.entries(rooms)) {
      if (room.players[socket.id]) {
        const p = room.players[socket.id];
        // Move para offline em vez de remover (fica visível na lista até clicar Sair)
        room.offline[p.token] = { name: p.name, is_gm: p.is_gm, token: p.token, vitals: p.vitals || {}, level: p.level || 0, bonus_level: p.bonus_level || 0 };
        delete room.players[socket.id];
        broadcastPlayers(roomId, room);
        saveRooms();
        break;
      }
    }
  });

  socket.on('chat_message', (data) => {
    const room = rooms[data.room_id];
    if (!room) return;
    const player = room.players[socket.id] || { name: 'Desconhecido' };
    let msg;
    if (data.chat_type === 'narrador') {
      msg = { type: 'narrador', author: 'Narrador', realAuthor: player.name, text: data.text, id: msgId() };
    } else if (data.chat_type === 'persona' && data.persona) {
      const persona = String(data.persona).slice(0, 32);
      msg = { type: 'persona', author: persona, realAuthor: player.name, text: data.text, id: msgId() };
    } else if (data.chat_type === 'highlight') {
      msg = { type: 'highlight', author: player.name, origAuthor: String(data.origAuthor || '').slice(0, 40), text: data.text, id: msgId() };
    } else if (data.chat_type === 'whisper' && data.target) {
      msg = { type: 'whisper', author: player.name, target: String(data.target).slice(0, 40), text: data.text, id: msgId() };
    } else {
      msg = { type: 'chat', author: player.name, text: data.text, id: msgId() };
    }
    room.messages.push(msg);
    emitToMsgAudience(io, room, data.room_id, msg, 'new_message', msg);
    saveRooms();
  });

  socket.on('clear_chat', (data) => {
    const room = rooms[data.room_id];
    if (!room) return;
    const player = room.players[socket.id];
    if (!player?.is_gm) return;
    room.messages = [];
    io.to(data.room_id).emit('chat_cleared');
    const msg = { type: 'system', text: `🗑️ O chat foi limpo por ${player.name}.`, id: msgId() };
    room.messages.push(msg);
    io.to(data.room_id).emit('new_message', msg);
    saveRooms();
  });

  socket.on('roll_dice', (data) => {
    const room = rooms[data.room_id];
    if (!room) return;
    const player = room.players[socket.id] || { name: 'Desconhecido' };
    const sides = parseInt(data.dice);
    const modifier = parseInt(data.modifier || 0);
    const count = parseInt(data.count || 1);
    const rolls = Array.from({ length: count }, () => Math.floor(Math.random() * sides) + 1);
    const total = rolls.reduce((a, b) => a + b, 0) + modifier;
    const modStr = modifier > 0 ? ` + ${modifier}` : modifier < 0 ? ` - ${Math.abs(modifier)}` : '';
    const rollsStr = rolls.length > 1 ? rolls.join(' + ') : String(rolls[0]);
    const detail = (rolls.length > 1 || modifier !== 0)
      ? `[${rollsStr}]${modStr} = **${total}**`
      : `**${total}**`;
    const msg = {
      type: 'roll', author: player.name,
      text: `rolou ${count}d${sides}${modStr}: ${detail}`,
      rolls, total, id: msgId()
    };
    room.messages.push(msg);
    io.to(data.room_id).emit('new_message', msg);
    saveRooms();
  });

  socket.on('token_add', (data) => {
    const room = rooms[data.room_id];
    if (!room) return;
    room.tokens[data.token.id] = data.token;
    io.to(data.room_id).emit('token_added', data.token);
    saveRooms();
  });

  socket.on('token_move', (data) => {
    const room = rooms[data.room_id];
    if (!room || !room.tokens[data.token_id]) return;
    room.tokens[data.token_id].x = data.x;
    room.tokens[data.token_id].y = data.y;
    const payload = { token_id: data.token_id, x: data.x, y: data.y };
    if (room.tokens[data.token_id].hidden) {
      for (const [sid, p] of Object.entries(room.players)) if (p.is_gm) io.to(sid).emit('token_moved', payload);
    } else {
      io.to(data.room_id).emit('token_moved', payload);
    }
    saveRooms();
  });

  socket.on('token_remove', (data) => {
    const room = rooms[data.room_id];
    if (!room) return;
    delete room.tokens[data.token_id];
    io.to(data.room_id).emit('token_removed', { token_id: data.token_id });
    saveRooms();
  });

  socket.on('token_update', (data) => {
    const room = rooms[data.room_id];
    if (!room || !room.tokens[data.token.id]) return;
    const wasHidden = !!room.tokens[data.token.id].hidden;
    Object.assign(room.tokens[data.token.id], data.token);
    const full = room.tokens[data.token.id];
    if (full.hidden) {
      // Só o GM continua vendo; quem via antes precisa "esquecer" o token
      for (const [sid, p] of Object.entries(room.players)) {
        if (p.is_gm) io.to(sid).emit('token_updated', full);
        else if (!wasHidden) io.to(sid).emit('token_removed', { token_id: full.id });
      }
    } else {
      io.to(data.room_id).emit('token_updated', full);
    }
    saveRooms();
  });

  socket.on('map_update', (data) => {
    const room = rooms[data.room_id];
    if (!room) return;
    Object.assign(room.map, data.map);
    io.to(data.room_id).emit('map_updated', data.map);
    saveRooms();
  });

  socket.on('pin_add', (data) => {
    const room = rooms[data.room_id];
    if (!room) return;
    const player = room.players[socket.id];
    if (!player?.is_gm) return;
    room.pins[data.pin.id] = data.pin;
    io.to(data.room_id).emit('pin_added', data.pin);
    saveRooms();
  });

  socket.on('pin_remove', (data) => {
    const room = rooms[data.room_id];
    if (!room) return;
    const player = room.players[socket.id];
    if (!player?.is_gm) return;
    delete room.pins[data.pin_id];
    io.to(data.room_id).emit('pin_removed', { pin_id: data.pin_id });
    saveRooms();
  });

  socket.on('pin_update', (data) => {
    const room = rooms[data.room_id];
    if (!room) return;
    const player = room.players[socket.id];
    if (!player?.is_gm) return;
    if (!room.pins[data.pin.id]) return;
    const wasHidden = !!room.pins[data.pin.id].hidden;
    Object.assign(room.pins[data.pin.id], data.pin);
    const full = room.pins[data.pin.id];
    if (full.hidden) {
      for (const [sid, p] of Object.entries(room.players)) {
        if (p.is_gm) io.to(sid).emit('pin_updated', full);
        else if (!wasHidden) io.to(sid).emit('pin_removed', { pin_id: full.id });
      }
    } else {
      io.to(data.room_id).emit('pin_updated', full);
    }
    saveRooms();
  });

  // ===================== PRESETS DE MAPA =====================
  socket.on('save_preset', (data) => {
    const room = rooms[data.room_id];
    if (!room) return;
    if (!room.players[socket.id]?.is_gm) return;
    const id = crypto.randomBytes(4).toString('hex');
    room.presets[id] = {
      id,
      name: (data.name || 'Mapa sem nome').slice(0, 60),
      map: JSON.parse(JSON.stringify(room.map)),
      pins: JSON.parse(JSON.stringify(room.pins)),
      tokens: JSON.parse(JSON.stringify(room.tokens))
    };
    const list = Object.values(room.presets).map(p => ({ id: p.id, name: p.name }));
    io.to(data.room_id).emit('presets_updated', { presets: list });
    saveRooms();
  });

  socket.on('load_preset', (data) => {
    const room = rooms[data.room_id];
    if (!room) return;
    if (!room.players[socket.id]?.is_gm) return;
    const preset = room.presets[data.preset_id];
    if (!preset) return;
    room.map    = JSON.parse(JSON.stringify(preset.map));
    room.pins   = JSON.parse(JSON.stringify(preset.pins));
    room.tokens = JSON.parse(JSON.stringify(preset.tokens));
    for (const [sid, p] of Object.entries(room.players)) {
      const visTokens = {};
      for (const [tid, t] of Object.entries(room.tokens)) { if (!t.hidden || p.is_gm) visTokens[tid] = t; }
      const visPins = {};
      for (const [pid, pin] of Object.entries(room.pins)) { if (!pin.hidden || p.is_gm) visPins[pid] = pin; }
      io.to(sid).emit('preset_loaded', { map: room.map, tokens: visTokens, pins: visPins });
    }
    saveRooms();
  });

  socket.on('rename_preset', (data) => {
    const room = rooms[data.room_id];
    if (!room) return;
    if (!room.players[socket.id]?.is_gm) return;
    if (!room.presets[data.preset_id]) return;
    room.presets[data.preset_id].name = (data.name || 'Mapa sem nome').slice(0, 60);
    const list = Object.values(room.presets).map(p => ({ id: p.id, name: p.name }));
    io.to(data.room_id).emit('presets_updated', { presets: list });
    saveRooms();
  });

  socket.on('delete_preset', (data) => {
    const room = rooms[data.room_id];
    if (!room) return;
    if (!room.players[socket.id]?.is_gm) return;
    delete room.presets[data.preset_id];
    const list = Object.values(room.presets).map(p => ({ id: p.id, name: p.name }));
    io.to(data.room_id).emit('presets_updated', { presets: list });
    saveRooms();
  });

  socket.on('share_sheet', (data) => {
    const room = rooms[data.room_id];
    if (!room) return;
    const sheet = data.sheet || {};
    if (room.players[socket.id]) {
      room.players[socket.id].sheet = sheet;
      room.players[socket.id].vitals = {
        vida: sheet.vida || '', vida_max: sheet['vida-max'] || '',
        sanidade: sheet.sanidade || '', sanidade_max: sheet['sanidade-max'] || '',
        energia: sheet.energia || '', energia_max: sheet['energia-max'] || '',
        avatar: sheet.avatar || null, char_name: sheet.name || ''
      };
    }
    io.to(data.room_id).emit('player_vitals_updated', {
      sid: socket.id, vitals: room.players[socket.id]?.vitals || {}
    });
    broadcastPlayers(data.room_id, room);
  });

  socket.on('request_player_sheet', (data) => {
    const room = rooms[data.room_id];
    if (!room) return;
    const requester = room.players[socket.id];
    if (requester?.is_gm) {
      const target = room.players[data.target_sid];
      const sheet = target?.sheet || {};
      socket.emit('player_sheet_data', { sid: data.target_sid, sheet, playerName: target?.name || '' });
    }
  });

  socket.on('update_vitals', (data) => {
    const room = rooms[data.room_id];
    if (!room) return;
    const targetSid = data.target_sid || socket.id;
    const requester = room.players[socket.id];
    if (targetSid === socket.id || requester?.is_gm) {
      if (room.players[targetSid]) room.players[targetSid].vitals = data.vitals;
      io.to(data.room_id).emit('player_vitals_updated', { sid: targetSid, vitals: data.vitals });
      broadcastPlayers(data.room_id, room);
    }
  });

  socket.on('update_level', (data) => {
    const room = rooms[data.room_id];
    if (!room) return;
    const requester = room.players[socket.id];
    if (!requester?.is_gm) return;
    const target = room.players[data.target_sid];
    if (!target) return;
    target.level = Math.max(0, Math.min(10, parseInt(data.level) || 0));
    target.bonus_level = Math.max(0, Math.min(5, parseInt(data.bonus_level) || 0));
    io.to(data.room_id).emit('player_level_updated', { sid: data.target_sid, level: target.level, bonus_level: target.bonus_level });
    broadcastPlayers(data.room_id, room);
    saveRooms();
  });

  function collectLibraryDescendants(library, id) {
    const result = [id];
    const stack = [id];
    while (stack.length) {
      const cur = stack.pop();
      for (const item of Object.values(library)) {
        if (item.parentId === cur) { result.push(item.id); stack.push(item.id); }
      }
    }
    return result;
  }

  // ---- Templates de ficha ----
  const _tplList = () => Object.values(globalTemplates).map(t => ({ id: t.id, name: t.name, builtin: !!t.builtin }));

  socket.on('get_templates', (data, ack) => {
    const room = rooms[data.room_id]; if (!room) return;
    if (typeof ack === 'function') ack({
      all_templates: _tplList(),
      templates: globalTemplates,
      active_template_id: room.active_template_id,
    });
  });

  socket.on('save_template', (data, ack) => {
    const room = rooms[data.room_id]; if (!room) return;
    const player = room.players[socket.id]; if (!player?.is_gm) { if (typeof ack === 'function') ack({ error: 'Sem permissão' }); return; }
    const tpl = data.template;
    if (!tpl || !tpl.id || tpl.builtin) { if (typeof ack === 'function') ack({ error: 'Template inválido' }); return; }
    globalTemplates[tpl.id] = { ...tpl, builtin: false };
    saveTemplates();
    const list = _tplList();
    io.to(data.room_id).emit('templates_updated', { all_templates: list });
    if (typeof ack === 'function') ack({ ok: true, all_templates: list });
  });

  socket.on('delete_template', (data, ack) => {
    const room = rooms[data.room_id]; if (!room) return;
    const player = room.players[socket.id]; if (!player?.is_gm) { if (typeof ack === 'function') ack({ error: 'Sem permissão' }); return; }
    const tpl = globalTemplates[data.template_id];
    if (!tpl || tpl.builtin) { if (typeof ack === 'function') ack({ error: 'Não é possível excluir este template' }); return; }
    delete globalTemplates[data.template_id];
    if (room.active_template_id === data.template_id) room.active_template_id = 'terror-sobrenatural';
    saveTemplates(); saveRooms();
    const list = _tplList();
    io.to(data.room_id).emit('templates_updated', { all_templates: list });
    if (typeof ack === 'function') ack({ ok: true, all_templates: list });
  });

  socket.on('set_room_template', (data, ack) => {
    const room = rooms[data.room_id]; if (!room) return;
    const player = room.players[socket.id]; if (!player?.is_gm) { if (typeof ack === 'function') ack({ error: 'Sem permissão' }); return; }
    const tpl = globalTemplates[data.template_id];
    if (!tpl) { if (typeof ack === 'function') ack({ error: 'Template não encontrado' }); return; }
    room.active_template_id = data.template_id;
    saveRooms();
    io.to(data.room_id).emit('room_template_changed', { template_id: data.template_id, template: tpl });
    if (typeof ack === 'function') ack({ ok: true, template: tpl });
  });

  socket.on('library_create', (data) => {
    const room = rooms[data.room_id];
    if (!room) return;
    const player = room.players[socket.id];
    if (!player?.is_gm) return;
    const type = data.type === 'folder' ? 'folder' : 'page';
    const item = {
      id: msgId(), type,
      name: String(data.name || (type === 'folder' ? 'Nova pasta' : 'Nova página')).slice(0, 80),
      parentId: data.parentId || null
    };
    if (type === 'page') item.content = '';
    room.library[item.id] = item;
    io.to(data.room_id).emit('library_item_created', item);
    saveRooms();
  });

  socket.on('library_rename', (data) => {
    const room = rooms[data.room_id];
    if (!room) return;
    const player = room.players[socket.id];
    if (!player?.is_gm) return;
    const item = room.library[data.id];
    if (!item) return;
    item.name = String(data.name || '').trim().slice(0, 80) || (item.type === 'folder' ? 'Nova pasta' : 'Nova página');
    io.to(data.room_id).emit('library_item_renamed', { id: item.id, name: item.name });
    saveRooms();
  });

  socket.on('library_update_content', (data) => {
    const room = rooms[data.room_id];
    if (!room) return;
    const player = room.players[socket.id];
    if (!player?.is_gm) return;
    const item = room.library[data.id];
    if (!item || item.type !== 'page') return;
    item.content = String(data.content || '').slice(0, 200000);
    io.to(data.room_id).emit('library_item_updated', { id: item.id, content: item.content });
    saveRooms();
  });

  socket.on('library_delete', (data) => {
    const room = rooms[data.room_id];
    if (!room) return;
    const player = room.players[socket.id];
    if (!player?.is_gm) return;
    if (!room.library[data.id]) return;
    const ids = collectLibraryDescendants(room.library, data.id);
    ids.forEach(id => delete room.library[id]);
    io.to(data.room_id).emit('library_item_deleted', { deletedIds: ids });
    saveRooms();
  });

  socket.on('file_message', (data) => {
    const room = rooms[data.room_id];
    if (!room) return;
    const player = room.players[socket.id] || { name: 'Desconhecido' };
    const category = ['enemy', 'clue', 'npc'].includes(data.category) ? data.category : 'none';
    const msg = {
      type: 'file', author: player.name,
      filename: data.filename, filetype: data.filetype, filedata: data.filedata,
      category, id: msgId()
    };
    io.to(data.room_id).emit('new_message', msg);
  });

  socket.on('delete_message', (data) => {
    const room = rooms[data.room_id];
    if (!room) return;
    const player = room.players[socket.id];
    if (!player) return;
    const msg = room.messages.find(m => m.id === data.msg_id);
    if (!msg) return;
    const isAuthor = msg.author === player.name || msg.realAuthor === player.name;
    if (!isAuthor && !player.is_gm) return;
    msg.deleted = true;
    msg.deletedBy = player.name;
    msg.deletedAt = Date.now();
    emitToMsgAudience(io, room, data.room_id, msg, 'message_deleted', { msg_id: data.msg_id, deletedBy: msg.deletedBy });
    saveRooms();
  });

  socket.on('edit_message', (data) => {
    const room = rooms[data.room_id];
    if (!room) return;
    const player = room.players[socket.id];
    if (!player) return;
    const msg = room.messages.find(m => m.id === data.msg_id);
    if (!msg) return;
    if (msg.type === 'roll' || msg.type === 'system' || msg.type === 'file' || msg.deleted) return;
    const isAuthor = msg.author === player.name || msg.realAuthor === player.name;
    if (!isAuthor) return;
    if (!msg.edits) msg.edits = [];
    msg.edits.push({ text: msg.text, editedAt: Date.now() });
    msg.text = String(data.text || '').slice(0, 700);
    msg.edited = true;
    emitToMsgAudience(io, room, data.room_id, msg, 'message_edited', { msg_id: data.msg_id, text: msg.text, editCount: msg.edits.length });
    saveRooms();
  });

  socket.on('attr_roll', (data) => {
    const room = rooms[data.room_id];
    if (!room) return;
    const player = room.players[socket.id] || { name: 'Desconhecido' };
    const label = String(data.label || 'Atributo').slice(0, 40);
    const value = parseInt(data.value) || 0;
    const roll = Math.floor(Math.random() * 12) + 1;
    const total = roll + value;
    const success = total >= 12;
    const msg = {
      type: 'roll', author: player.name,
      text: `testou ${label} (+${value}): 1d12 (${roll}) + ${value} = **${total}** → ${success ? 'SUCESSO ✅' : 'FALHA ❌'}`,
      rolls: [roll], total, id: msgId()
    };
    room.messages.push(msg);
    io.to(data.room_id).emit('new_message', msg);
    saveRooms();
  });

  socket.on('notes_update', (data) => {
    const room = rooms[data.room_id];
    if (!room) return;
    room.notes = String(data.notes || '').slice(0, 20000);
    io.to(data.room_id).emit('notes_updated', { notes: room.notes });
    saveRooms();
  });
});

function createServer(port) {
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(port, () => {
      console.log(`Mesa RPG Digital rodando na porta ${port}`);
      resolve();
    });
  });
}

// Auto-ping: evita hibernação no Render (free tier) pingando a cada 14 min
function startKeepAlive(url) {
  setInterval(() => {
    fetch(url).catch(() => {});
  }, 14 * 60 * 1000);
  console.log(`Keep-alive ativo → ${url}`);
}

// Roda direto se não for importado pelo Electron
if (require.main === module) {
  const PORT = process.env.PORT || 5000;
  connectMongo().then(() => loadRooms()).then(() => loadTemplates()).then(() => createServer(PORT)).then(() => {
    if (process.env.RENDER_EXTERNAL_URL) startKeepAlive(process.env.RENDER_EXTERNAL_URL);
  });
}

module.exports = { createServer, connectMongo, loadRooms, loadTemplates };
