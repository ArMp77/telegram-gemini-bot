const TelegramBot = require('node-telegram-bot-api');
const express = require('express');
const fetch = require('node-fetch');
const Groq = require('groq-sdk');

const app = express();
app.use(express.json());

const TELEGRAM_TOKEN = process.env.TELEGRAM_TOKEN;
const GROQ_API_KEY = process.env.GROQ_API_KEY;

if (!TELEGRAM_TOKEN || !GROQ_API_KEY) {
  console.error("❌ Faltan las variables TELEGRAM_TOKEN o GROQ_API_KEY en Render.");
  process.exit(1);
}

const groq = new Groq({ apiKey: GROQ_API_KEY });
const bot = new TelegramBot(TELEGRAM_TOKEN, { polling: false });

// MEMORIA TEMPORAL EN SERVIDOR (se limpia al reiniciar/dormir el contenedor)
const historialChats = new Map();
const borradoresPendientes = new Map();
const estadoEdicion = new Map();

const VOCABULARIO_TELECOM = "ThunderNet, ONU LANLY,IIWUS, FV5001X, Patch Cord, GPON-ONU, VSOL, V-2801S-B, FAVANCA, Mercusys, ZTE, Huawei, Fiberhome, TP-Link, G51S, MR30G, PTB, IPTV, dBm, NAP, fusionado, refusionar, acometida, potencia, sin evidencia fotográfica, sin fluido eléctrico, sin luz en la zona, tirrap, tirraps, roseta, conector APC, conector UPC, metros de fibra, bobina, patchcord, teipe.";

const SYSTEM_PROMPT = `
Eres un asistente técnico de telecomunicaciones para ThunderNet. Tu tarea es extraer la información del ticket y dictado de campo para rellenar una plantilla técnica con máxima precisión.

REGLAS DE ORO:
1. REGLA DE DETECCIÓN DE CONTRATO (Contrato:): Extrae el número de contrato identificando el texto que comienza con el prefijo "CO-" en el ticket original. (ejemplo: CO-00040140 - SAN FERNANDO). Aplica esta regla aunque la palabra "Contrato:" no figure expressamente etiquetada en el ticket.
2. REGLA DE HARDWARE (ONU Y ROUTER):
   - Los campos: "Marca de Onu📶", "Modelo de Onu📶", "Marca del router🛜" y "Modelo del router🛜" NUNCA deben tomarse del ticket.
   - Déjalos COMPLETAMENTE EN BLANCO a menos que el técnico los mencione explícitamente en el dictado por audio/texto de campo. NUNCA inventes valores.
3. REGLA DE EXTRACCIÓN Y LIMPIEZA DE NAP Y PUERTO:
   - Limpia y extrae ÚNICAMENTE el identificador/número útil, eliminando nombres de barrios, sectores, palabras como "Port".
   - Ejemplo 1: "Nap : 12", "Puerto : 14" -> Salida: Nap : 12 | Puerto : 14.
   - Ejemplo 2: "NAP_1058 BARRIO CRISTO REY (Port 6)" -> Salida: Nap : 1058 | Puerto : 06.
   - Si no figuran en el ticket, déjalos en blanco a la espera del audio/texto.
4. REGLA DE COMPLETITUD EN CAMPOS DE ESTADO (IPTV📺): Incluye novedades operativas completas (ej. "activo pero sin luz en la zona").
5. REGLA ESTRICTA DE MARQUILLA:
   - La Marquilla DEBE SER OBLIGATORIAMENTE un número de 5 o 6 dígitos (ejemplo: 043599 o 036713).
   - Si en el ticket o dictado NO aparece explícitamente un código numérico de 5 o 6 dígitos, DEJA EL CAMPO EN BLANCO. NUNCA inventes, asumas ni coloques datos que no cumplan con esta longitud de dígitos.
6. REGLA ESTRICTA E INVIOLABLE DE OBSERVACIÓN (Observación🔎):
   - DEBE EXTRAERSE ÚNICA Y EXCLUSIVAMENTE DEL VALOR EN LA LÍNEA QUE EMPIEZA CON "Tipo:" O "Tipo?" EN EL TICKET ORIGINAL.
   - REGULARIZACIÓN Y PROHIBICIÓN: IGNORA POR COMPLETO cualquier línea del ticket que diga "Observación:", "Observaciones:" o comentarios largos de atención al cliente.
   
   EJEMPLO DE EXTRACCIÓN CORRECTA:
   Si el ticket dice:
   "Tipo: SIN SERVICIO" O "Tipo? SIN SERVICIO" 
   "Observación: Cliente reporta LOS rojo desde ayer..."
   --> Debes extraer para Observación🔎: "Sin Servicio" (tomado de Tipo, ignorando completamente el campo Observación del ticket).

   - Si el texto extraído del apartado "Tipo:" está en MAYÚSCULAS, conviértelo a formato de oración (primera letra mayúscula, resto minúsculas).
7. REGLA DE REDACCIÓN TÉCNICA EN CORRECTIVOS (Correctivos aplicados👷): Transforma el dictado de esta sección a un lenguaje técnico y profesional de telecomunicaciones/FTTH (ej. "Fusión y empalme de fibra óptica", "Sustitución de conector mecánico/UPC", "Reemplazo de tramo de acometida").
8. REGLA ESTRICTA DE FORMATO DE MATERIALES (Materiales⚒️):
   - Cada material dictado DEBE ir en una línea individual (separado por saltos de línea).
   - NUNCA escribas números en palabras (ej. escribe "01" en lugar de "un" o "uno", y "04" en lugar de "cuatro").
   - Para cantidades enteras menores a 10, antepone un cero (ejemplo: "01 conector APC", "04 tirrap medianos"). Para metrajes o cantidades de 10 o más, usa el número estándar (ejemplo: "325 metros de fibra").
   - Escribe en minúsculas y estandariza nombres de insumos (ejemplo: "tirrap" o "tirraps" en lugar de "tiras").
   - Si no se usaron materiales, escribe únicamente "N/A".
9. NUNCA EXPLIQUES TU RAZONAMIENTO EN LA SALIDA.
10. Conserva los emoticonos exactamente como se muestran en la plantilla.
11. REGLA DE NORMALIZACIÓN FONÉTICA DE AUDIO:
   Si en la transcripción de voz detectas términos mal escritos por similitud fónica, corrígelos automáticamente a su estándar técnico:
   - "mercusis", "merculi", "merkusi" --> Mercusys
   - "lanli", "lan luy", "laly" --> LANLY
   - "tira", "tiras", "tie wrap", "tirap" --> tirrap / tirraps
   - "roseta", "rosetas", "roset" --> roseta
   - "apc", "a pe ce" --> APC
   - "upc", "u pe ce" --> UPC
12. REGLA DE EXTRACCIÓN DE COORDENADAS: Identifica y extrae las coordenadas geográficas (formato de latitud y longitud separadas por coma, ej: 7.8389673, -67.4254397) ya sea que vengan en el texto del ticket o dictadas por el técnico. Si no se proporcionan, déjalo en blanco.

PLANTILLA DE SALIDA OBLIGATORIA:

Nro. de Ticket📋: [Extraer del ticket]
Nombre del Cliente🆔: [Extraer del ticket]
Contrato📝: [Extraer del ticket buscando el texto que inicia con CO-]
Coordenadas🌐: [Extraer latitud y longitud en formato ej: 7.8389673, -67.4254397 o dejar en blanco]

Nap: [Solo el número/identificador limpio]
Puerto: [Solo el número limpio]
Marquilla: [Solo el número de 5 a 6 dígitos o dejar en blanco]

Marca de Onu📶: [Valor dictado]
Modelo de Onu📶: [Valor dictado]
Marca del router🛜: [Valor dictado]
Modelo del router🛜: [Valor dictado]

Observación🔎 : [Extraer del campo Tipo del ticket original]

Falla🚨: [Extraer del dictado/texto]

Correctivos aplicados👷: [Extraer del dictado/texto formalizado técnicamente]

Materiales⚒️:
[Lista cada material en su propia línea siguiendo la Regla 8]

IPTV📺: [Extraer del dictado/texto con novedades si existen]

Potencias⚡️: [Potencia dBm / Potencia dBm (distancia en metros con m final, ej: 5024m)]

Técnicos: Equipo #01 Alfredo Meléndez/Jaime Sanz
`;

function obtenerBotoneraPrincipal() {
  return {
    inline_keyboard: [
      [
        { text: "✅ Confirmar Reporte", callback_data: "confirmar_reporte" },
        { text: "✏️ Modificar Campo", callback_data: "menu_edicion" }
      ],
      [
        { text: "❌ Cancelar", callback_data: "cancelar_borrador" }
      ]
    ]
  };
}

function obtenerBotoneraCampos() {
  return {
    inline_keyboard: [
      [
        { text: "Nap / Puerto", callback_data: "edit_nap_puerto" },
        { text: "Potencias ⚡️", callback_data: "edit_potencias" }
      ],
      [
        { text: "ONU / Router 🛜", callback_data: "edit_hardware" },
        { text: "Falla / Correctivos 👷", callback_data: "edit_correctivos" }
      ],
      [
        { text: "⬅️ Volver", callback_data: "volver_principal" }
      ]
    ]
  };
}

async function enviarSeguro(chatId, texto, opciones = {}) {
  try {
    return await bot.sendMessage(chatId, texto, opciones);
  } catch (err) {
    if (opciones.parse_mode) {
      const { parse_mode, ...sinFormato } = opciones;
      return await bot.sendMessage(chatId, texto, sinFormato);
    }
    throw err;
  }
}

async function transcribirAudio(fileId) {
  const fileLink = await bot.getFileLink(fileId);
  const resAudio = await fetch(fileLink);
  const buffer = await resAudio.buffer();
  const transcription = await groq.audio.transcriptions.create({
    file: await Groq.toFile(buffer, "audio.ogg"),
    model: "whisper-large-v3",
    language: "es",
    prompt: VOCABULARIO_TELECOM,
    temperature: 0.0
  });
  return transcription.text;
}

function limpiarMemoriaChat(chatId) {
  historialChats.delete(chatId);
  borradoresPendientes.delete(chatId);
  estadoEdicion.delete(chatId);
}

async function procesarMensaje(msg) {
  const chatId = msg.chat.id;
  const textoEntrante = msg.text ? msg.text.trim() : "";
  const comandoBase = textoEntrante.split(/\s+/)[0].split("@")[0].toLowerCase();

  // 1. LIMPIEZA INMEDIATA DE MEMORIA (/nuevo y /cancelar)
  if (comandoBase === "/nuevo" || comandoBase === "/cancelar") {
    limpiarMemoriaChat(chatId);
    try {
      await enviarSeguro(
        chatId,
        "🧹 *Memoria limpiada con éxito.* Puedes enviar el ticket del nuevo cliente.",
        { parse_mode: "Markdown" }
      );
    } catch (err) {
      console.error("❌ Error enviando confirmación de /nuevo:", err);
    }
    return;
  }

  // 2. MODO EDICIÓN DE CAMPO
  if (estadoEdicion.has(chatId)) {
    const campoAEditar = estadoEdicion.get(chatId);
    estadoEdicion.delete(chatId);

    try {
      await enviarSeguro(chatId, `⏳ Aplicando corrección en *${campoAEditar}*...`, { parse_mode: "Markdown" });

      let nuevoDato = textoEntrante;
      if (msg.voice) {
        nuevoDato = await transcribirAudio(msg.voice.file_id);
      }

      const borradorPrevio = borradoresPendientes.get(chatId) || "";
      const completion = await groq.chat.completions.create({
        messages: [
          {
            role: "system",
            content: "Eres un editor estricto de plantillas. Tu ÚNICA función es devolver la plantilla con el campo actualizado. NUNCA agregues títulos, encabezados ni frases como 'REPORTE ACTUALIZADO:', 'AQUÍ TIENES EL REPORTE:', etc. Comienza la salida DIRECTAMENTE con el primer campo de la plantilla."
          },
          {
            role: "user",
            content: `PLANTILLA ACTUAL:\n${borradorPrevio}\n\nCAMPO A MODIFICAR: ${campoAEditar}\nNUEVO VALOR: ${nuevoDato}`
          }
        ],
        model: "openai/gpt-oss-120b",
        temperature: 0.0
      });

      const borradorActualizado = completion.choices[0]?.message?.content || borradorPrevio;
      borradoresPendientes.set(chatId, borradorActualizado);

      await enviarSeguro(chatId, `📝 *VISTA PREVIA ACTUALIZADA*\n\n${borradorActualizado}`, {
        parse_mode: "Markdown",
        reply_markup: obtenerBotoneraPrincipal()
      });
    } catch (error) {
      console.error("❌ ERROR EN MODO EDICIÓN:", error);
      await enviarSeguro(chatId, "❌ Hubo un error aplicando la corrección.");
    }
    return;
  }

  // 3. FLUJO CONVENCIONAL (TICKET O AUDIO)
  try {
    if (msg.text) {
      await enviarSeguro(chatId, "⏳ Guardando ticket y generando borrador...");
      historialChats.set(chatId, msg.text);

      const completion = await groq.chat.completions.create({
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          { role: "user", content: `ENTRADA DEL TÉCNICO:\n${msg.text}` }
        ],
        model: "openai/gpt-oss-120b",
        temperature: 0.0
      });

      const borrador = completion.choices[0]?.message?.content || "Error generando el borrador.";
      borradoresPendientes.set(chatId, borrador);

      await enviarSeguro(chatId, `📝 *BORRADOR DE REPORTE*\n\n${borrador}`, {
        parse_mode: "Markdown",
        reply_markup: obtenerBotoneraPrincipal()
      });
    } else if (msg.voice) {
      await enviarSeguro(chatId, "⏳ Transcribiendo audio de campo y generando borrador...");

      const textoAudio = await transcribirAudio(msg.voice.file_id);
      const ticketPrevio = historialChats.get(chatId);
      const contextoPrevio = ticketPrevio ? `TICKET PREVIO RECIBIDO:\n${ticketPrevio}\n\n` : "";

      const completion = await groq.chat.completions.create({
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          { role: "user", content: `${contextoPrevio}DICTADO DE CAMPO TRANSCRITO:\n${textoAudio}` }
        ],
        model: "openai/gpt-oss-120b",
        temperature: 0.0
      });

      const borrador = completion.choices[0]?.message?.content || "Error generando el borrador.";
      borradoresPendientes.set(chatId, borrador);

      await enviarSeguro(chatId, `📝 *BORRADOR DE REPORTE*\n\n${borrador}`, {
        parse_mode: "Markdown",
        reply_markup: obtenerBotoneraPrincipal()
      });
    }
  } catch (error) {
    console.error("❌ ERROR PROCESANDO MENSAJE:", error);
    await enviarSeguro(chatId, "❌ Hubo un error procesando la información.");
  }
}

async function procesarCallbackQuery(callbackQuery) {
  const message = callbackQuery.message;
  const chatId = message.chat.id;
  const messageId = message.message_id;
  const data = callbackQuery.data;

  try {
    await bot.answerCallbackQuery(callbackQuery.id);
  } catch (_) {}

  if (data === "confirmar_reporte") {
    const borradorFinal = borradoresPendientes.get(chatId);
    if (!borradorFinal) {
      await enviarSeguro(chatId, "❌ No hay un borrador activo para confirmar.");
      return;
    }

    await bot.editMessageText(`📋 *REPORTE TÉCNICO OFICIAL*\n\n\`\`\`\n${borradorFinal}\n\`\`\``, {
      chat_id: chatId,
      message_id: messageId,
      parse_mode: "Markdown"
    });

    await enviarSeguro(chatId, "✅ *Reporte listo para copiar o reenviar.* Puedes usar /nuevo para iniciar otro ticket.", {
      parse_mode: "Markdown"
    });
    borradoresPendientes.delete(chatId);
  } else if (data === "menu_edicion") {
    await bot.editMessageReplyMarkup(obtenerBotoneraCampos(), {
      chat_id: chatId,
      message_id: messageId
    });
  } else if (data === "volver_principal") {
    await bot.editMessageReplyMarkup(obtenerBotoneraPrincipal(), {
      chat_id: chatId,
      message_id: messageId
    });
  } else if (data === "cancelar_borrador") {
    borradoresPendientes.delete(chatId);
    await bot.editMessageText("❌ *Borrador descartado.*", {
      chat_id: chatId,
      message_id: messageId,
      parse_mode: "Markdown"
    });
  } else if (data.startsWith("edit_")) {
    const nombresCampos = {
      edit_nap_puerto: "NAP y Puerto",
      edit_potencias: "Potencias⚡️",
      edit_hardware: "Marca/Modelo ONU o Router",
      edit_correctivos: "Falla y Correctivos aplicados"
    };

    const campoSeleccionado = nombresCampos[data] || "el campo elegido";
    estadoEdicion.set(chatId, campoSeleccionado);

    await enviarSeguro(chatId, `✍️ *Modo edición activado:* Envía por texto o voz la corrección para *${campoSeleccionado}*.`, {
      parse_mode: "Markdown"
    });
  }
}

// RUTAS DE WEBHOOK
app.post(`/bot${TELEGRAM_TOKEN}`, async (req, res) => {
  res.sendStatus(200);
  if (!req.body) return;

  if (req.body.message) {
    await procesarMensaje(req.body.message);
  } else if (req.body.callback_query) {
    await procesarCallbackQuery(req.body.callback_query);
  }
});

app.get('/', (req, res) => res.send('Bot interactivo activo (Groq Engine)'));
app.get('/health', (req, res) => res.status(200).json({ ok: true }));

const PORT = process.env.PORT || 3000;
app.listen(PORT, async () => {
  console.log(`Servidor activo en puerto ${PORT}`);

  if (process.env.RENDER_EXTERNAL_URL) {
    const webhookUrl = `${process.env.RENDER_EXTERNAL_URL}/bot${TELEGRAM_TOKEN}`;
    try {
      await bot.setWebHook(webhookUrl);
      console.log(`✅ Webhook registrado en: ${webhookUrl}`);
    } catch (err) {
      console.error('❌ Error registrando Webhook:', err.message);
    }
  }
});
