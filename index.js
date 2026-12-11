const {
    default: makeWASocket,
    useMultiFileAuthState,
    DisconnectReason,
    fetchLatestBaileysVersion,
    makeCacheableSignalKeyStore
} = require('@whiskeysockets/baileys');
const pino = require('pino');
const express = require('express');
const yts = require('yt-search');
const ytdl = require('@distube/ytdl-core');
const { GoogleGenAI } = require('@google/genai');
const { exec } = require('child_process');
const ffmpegPath = require('ffmpeg-static');
const fs = require('fs');
const path = require('path');

// ================= CONFIGURATION =================
const PHONE_NUMBER = process.env.PHONE_NUMBER || "";
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || "";
const PREFIX = ".";
// =================================================

const ai = GEMINI_API_KEY ? new GoogleGenAI({ apiKey: GEMINI_API_KEY }) : null;

const app = express();
const PORT = process.env.PORT || 3000;
app.get('/', (req, res) => res.send('WhatsApp AI & Music Bot is Running!'));
app.listen(PORT, () => console.log(`Server listening on port ${PORT}`));

async function startBot() {
    const { state, saveCreds } = await useMultiFileAuthState('auth_info');
    const { version } = await fetchLatestBaileysVersion();

    const sock = makeWASocket({
        version,
        logger: pino({ level: 'silent' }),
        printQRInTerminal: false,
        auth: {
            creds: state.creds,
            keys: makeCacheableSignalKeyStore(state.keys, pino({ level: 'silent' })),
        },
        browser: ['Ubuntu', 'Chrome', '20.0.04']
    });

    if (!sock.authState.creds.registered) {
        if (!PHONE_NUMBER) {
            console.log("❌ ERROR: PHONE_NUMBER environment variable set pannala!");
            return;
        }
        setTimeout(async () => {
            try {
                let code = await sock.requestPairingCode(PHONE_NUMBER.replace(/[^0-9]/g, ''));
                code = code?.match(/.{1,4}/g)?.join("-") || code;
                console.log(`\n========================================`);
                console.log(`🔗 UNODA PAIRING CODE: ${code}`);
                console.log(`========================================\n`);
            } catch (err) {
                console.log("Pairing code error:", err);
            }
        }, 3000);
    }

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', (update) => {
        const { connection, lastDisconnect } = update;
        if (connection === 'close') {
            const shouldReconnect = lastDisconnect?.error?.output?.statusCode !== DisconnectReason.loggedOut;
            console.log('Connection closed. Reconnecting:', shouldReconnect);
            if (shouldReconnect) startBot();
        } else if (connection === 'open') {
            console.log('✅ Bot Successfully Connected to WhatsApp!');
        }
    });

    sock.ev.on('messages.upsert', async ({ messages }) => {
        try {
            const msg = messages[0];
            if (!msg.message) return;

            const from = msg.key.remoteJid;
            const text = msg.message.conversation ||
                         msg.message.extendedTextMessage?.text || "";

            if (!text.startsWith(PREFIX)) return;

            const args = text.slice(PREFIX.length).trim().split(/ +/);
            const command = args.shift()?.toLowerCase();
            const query = args.join(" ");

            if (command === 'menu' || command === 'help') {
                const menuText = `🤖 *AI & MUSIC BOT MENU*\n\n` +
                                 `🎵 *${PREFIX}song <song name>* - Song-a Voice Note-aa anupum\n` +
                                 `🧠 *${PREFIX}ai <question>* - Gemini AI kitta ethuvum kelunga\n`;
                await sock.sendMessage(from, { text: menuText }, { quoted: msg });
            }

            if (command === 'song' || command === 'play') {
                if (!query) {
                    return sock.sendMessage(from, { text: `❌ Paatu peru sollunga! Example: *${PREFIX}song Adi Pene*` }, { quoted: msg });
                }

                await sock.sendMessage(from, { text: `🔍 *${query}* theduren... Konjam wait pannunga.` }, { quoted: msg });

                const searchRes = await yts(query);
                const video = searchRes?.videos?.[0];
                if (!video) {
                    return sock.sendMessage(from, { text: `❌ Indha paatu kidaikala.` }, { quoted: msg });
                }

                const tempInput = path.join(__dirname, `temp_${Date.now()}.mp4`);
                const tempOutput = path.join(__dirname, `voice_${Date.now()}.ogg`);

                const audioStream = ytdl(video.url, {
                    filter: 'audioonly',
                    quality: 'highestaudio',
                    highWaterMark: 1 << 25
                });

                audioStream.on('error', async (streamErr) => {
                    console.error("Stream Error:", streamErr);
                    if (fs.existsSync(tempInput)) fs.unlinkSync(tempInput);
                    await sock.sendMessage(from, { text: `❌ Audio download panrathula error vandhuduchu.` }, { quoted: msg });
                });

                const writeStream = fs.createWriteStream(tempInput);
                audioStream.pipe(writeStream);

                writeStream.on('finish', () => {
                    exec(`"${ffmpegPath}" -y -i "${tempInput}" -c:a libopus -b:a 64k -vbr on -compression_level 10 "${tempOutput}"`, async (err) => {
                        if (fs.existsSync(tempInput)) fs.unlinkSync(tempInput);
                        if (err) {
                            console.error("FFmpeg Error:", err);
                            return sock.sendMessage(from, { text: `❌ Audio convert panrathula error.` }, { quoted: msg });
                        }

                        await sock.sendMessage(from, {
                            audio: fs.readFileSync(tempOutput),
                            mimetype: 'audio/ogg; codecs=opus',
                            ptt: true
                        }, { quoted: msg });

                        if (fs.existsSync(tempOutput)) fs.unlinkSync(tempOutput);
                    });
                });
            }

            if (command === 'ai' || command === 'ask') {
                if (!query) {
                    return sock.sendMessage(from, { text: `❌ Enna kekanum? Example: *${PREFIX}ai Tamil nadu capital enna?*` }, { quoted: msg });
                }
                if (!GEMINI_API_KEY || !ai) {
                    return sock.sendMessage(from, { text: `❌ Gemini API Key set pannala!` }, { quoted: msg });
                }

                const response = await ai.models.generateContent({
                    model: 'gemini-2.5-flash',
                    contents: query,
                });

                await sock.sendMessage(from, { text: response.text }, { quoted: msg });
            }

        } catch (error) {
            console.error("Message Error:", error);
        }
    });
}

startBot();
