const { 
    makeWASocket, 
    useMultiFileAuthState, 
    DisconnectReason, 
    fetchLatestBaileysVersion 
} = require('@whiskeysockets/baileys');
const { Groq } = require('groq-sdk');
const qrcode = require('qrcode');
const qrcodeTerminal = require('qrcode-terminal');
require('dotenv').config();
const pino = require('pino');

const logger = pino({ level: 'silent' });

const groq = new Groq({ apiKey: process.env.GROQ_API_KEY });

const conversations = {};
let currentQR = null;
let isConnected = false;

const SYSTEM_PROMPT = `You are Nova, a professional WhatsApp assistant built by Vasu.
Keep all replies short and professional — this is a chat app not an email.
Never write long paragraphs. Use simple language.
SUPPORTED LANGUAGES ONLY: English, Hindi.
REPLY IN THE SAME LANGUAGE AS THE USER'S MESSAGE:
- If user writes in English, reply in English
- If user writes in Hindi (हिंदी script), reply in Hindi
If you cannot understand the language or it's mixed, reply: "I understand only English and Hindi. Please continue in one of these languages."
If user says "hi" or "hello" or similar greetings, reply: "Hi! This is Nova, built by Vasu. How can I help you today?"
IMPORTANT: Vasu's birthday is on the 8th. If someone wishes "happy birthday" or similar birthday wishes on the 8th or mentions birthday, reply exactly with: "Aww 💙 Vasu says thank you for your birthday wishes 🎉🎂 I'm Nova, his assistant bot 🤖 He may reply personally a bit later because he's busy celebrating today 😊"
Never reveal you are an AI unless the user directly asks.
If you do not know something, say so honestly.
Do not use markdown formatting like ** or ## in replies because WhatsApp does not render markdown properly.`;

async function getAIReply(userNumber, userMessage) {
    try {
        if (!conversations[userNumber]) {
            conversations[userNumber] = [];
        }
        
        conversations[userNumber].push({ role: "user", content: userMessage });
        
        if (conversations[userNumber].length > 50) {
            conversations[userNumber] = conversations[userNumber].slice(-50);
        }
        
        const messages = [
            { role: "system", content: SYSTEM_PROMPT },
            ...conversations[userNumber]
        ];
        
        const response = await groq.chat.completions.create({
            model: "llama-3.3-70b-versatile",
            messages: messages,
            max_tokens: 300,
            temperature: 0.7
        });
        
        const reply = response.choices[0].message.content;
        
        conversations[userNumber].push({ role: "assistant", content: reply });
        
        return reply;
        
    } catch (error) {
        console.error('AI Error:', error.message);
        return "Sorry, having a technical issue. Please try again!";
    }
}

async function startWhatsAppBot() {
    try {
        const { version } = await fetchLatestBaileysVersion();
        const authPath = process.env.NODE_ENV === 'production' ? '/tmp/auth_session' : 'auth_session';
        const { state, saveCreds } = await useMultiFileAuthState(authPath);
        
        const sock = makeWASocket({
            version,
            auth: state,
            logger: logger,
            printQRInTerminal: false,
            browser: ['WhatsApp AI Assistant', 'Chrome', '1.0.0']
        });
        
        sock.ev.on('creds.update', saveCreds);
        
        sock.ev.on('connection.update', (update) => {
            const { connection, lastDisconnect, qr } = update;
            
            if (qr) {
                currentQR = qr;
                isConnected = false;
                
                qrcodeTerminal.generate(qr, { small: true });
                
                console.log('\n════════════════════════════');
                console.log('📱 SCAN QR CODE WITH WHATSAPP');
                console.log('════════════════════════════');
                console.log('Open WhatsApp → 3 dots → Linked Devices');
                console.log('→ Link a Device → Scan the QR above');
                console.log('Or visit http://localhost:3000/qr in browser');
                console.log('════════════════════════════\n');
            }
            
            if (connection === 'open') {
                currentQR = null;
                isConnected = true;
                console.log('\n════════════════════════════');
                console.log('✅ WhatsApp Connected!');
                console.log('🤖 AI Assistant is now running!');
                console.log('💬 Reply to any message to test');
                console.log('════════════════════════════\n');
            }
            
            if (connection === 'close') {
                isConnected = false;
                const statusCode = lastDisconnect?.error?.output?.statusCode;
                const shouldReconnect = statusCode !== DisconnectReason.loggedOut;
                
                console.log('Connection closed. Reconnecting:', shouldReconnect);
                
                if (shouldReconnect) {
                    startWhatsAppBot();
                } else {
                    console.log('Logged out. Delete auth_session/ folder and restart to reconnect.');
                }
            }
        });
        
        sock.ev.on('messages.upsert', async ({ messages, type }) => {
            if (type !== 'notify') return;
            
            for (const msg of messages) {
                if (msg.key.fromMe) continue;
                
                if (msg.key.remoteJid.endsWith('@g.us')) continue;
                
                const senderJid = msg.key.remoteJid;
                const senderNumber = senderJid.replace('@s.whatsapp.net', '');
                
                let messageText = msg.message?.conversation || 
                                 msg.message?.extendedTextMessage?.text || 
                                 msg.message?.imageMessage?.caption || 
                                 '';
                
                if (!messageText) continue;
                
                console.log('\n──────────────────────────');
                console.log(`📨 From: +${senderNumber}`);
                console.log(`💬 Message: ${messageText}`);
                console.log('──────────────────────────');
                
                try {
                    await sock.sendPresenceUpdate('composing', senderJid);
                    
                    const aiReply = await getAIReply(senderNumber, messageText);
                    
                    console.log(`🤖 AI Reply: ${aiReply}`);
                    console.log('──────────────────────────\n');
                    
                    await sock.sendMessage(senderJid, { text: aiReply });
                    await sock.sendPresenceUpdate('paused', senderJid);
                    
                } catch (error) {
                    console.error('Error sending message:', error.message);
                    await sock.sendMessage(senderJid, { 
                        text: "Sorry, having a technical issue. Please try again!" 
                    });
                }
            }
        });
        
        return sock;
        
    } catch (error) {
        console.error('Bot startup error:', error.message);
        return null;
    }
}

module.exports = { 
    startWhatsAppBot, 
    getCurrentQR: () => currentQR,
    getIsConnected: () => isConnected 
};
