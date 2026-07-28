'use strict';

const axios = require('axios');

const API_VERSION = process.env.META_API_VERSION || 'v25.0';
const PHONE_NUMBER_ID = process.env.META_PHONE_NUMBER_ID;
const ACCESS_TOKEN = process.env.META_WHATSAPP_TOKEN;

function _messagesUrl() {
	if (!PHONE_NUMBER_ID) {
		throw new Error('META_PHONE_NUMBER_ID is missing in environment');
	}
	return `https://graph.facebook.com/${API_VERSION}/${PHONE_NUMBER_ID}/messages`;
}

async function _postMessage(payload) {
	if (!ACCESS_TOKEN) {
		throw new Error('META_WHATSAPP_TOKEN is missing in environment');
	}

	const url = _messagesUrl();
	const action = payload.status === 'read' ? 'mark_as_read' : payload.type;
	console.log('➡️ MetaSender POST ->', url, { action, to: payload.to || null });
	try {
		const response = await axios.post(url, payload, {
			headers: {
				Authorization: `Bearer ${ACCESS_TOKEN}`,
				'Content-Type': 'application/json',
			},
			timeout: 15000,
		});
		console.log('✅ MetaSender success:', response.status, { action });
		return response.data;
	} catch (err) {
		console.error('❌ MetaSender error:', err.response?.status, { action, error: err.response?.data || err.message });
		throw err;
	}
}

const MetaSender = {
	async sendText(to, body) {
		if (!to || !body) return null;
		return _postMessage({
			messaging_product: 'whatsapp',
			to,
			type: 'text',
			text: {
				preview_url: false,
				body,
			},
		});
	},

	/**
	 * @param {string} to
	 * @param {{body:string, buttons:Array<{id:string,title:string}>}} payload
	 */
	async sendInteractiveButtons(to, payload) {
		const buttons = (payload?.buttons || []).slice(0, 3).map((b) => ({
			type: 'reply',
			reply: {
				id: String(b.id).slice(0, 256),
				title: String(b.title).slice(0, 20),
			},
		}));

		if (!to || !payload?.body || buttons.length === 0) return null;

		try {
			return await _postMessage({
				messaging_product: 'whatsapp',
				to,
				type: 'interactive',
				interactive: {
					type: 'button',
					body: { text: payload.body },
					action: { buttons },
				},
			});
		} catch (error) {
			console.warn('Interactive button send failed, falling back to text:', error.response?.data || error.message);
			return this.sendText(to, `${payload.body}\n\nReply: 1 = Haan, 2 = Nahi`);
		}
	},

	/**
	 * @param {string} to
	 * @param {{body:string,button:string,sections:Array<{title:string,rows:Array<{id:string,title:string,description?:string}>}>}} payload
	 */
	async sendInteractiveList(to, payload) {
		const sections = (payload?.sections || []).map((section) => ({
			title: String(section.title || '').slice(0, 24),
			rows: (section.rows || []).slice(0, 10).map((row) => ({
				id: String(row.id).slice(0, 200),
				title: String(row.title).slice(0, 24),
				description: row.description ? String(row.description).slice(0, 72) : undefined,
			})),
		})).filter((section) => section.rows.length > 0);

		if (!to || !payload?.body || !payload?.button || sections.length === 0) return null;

		try {
			return await _postMessage({
				messaging_product: 'whatsapp',
				to,
				type: 'interactive',
				interactive: {
					type: 'list',
					body: { text: payload.body },
					action: {
						button: String(payload.button).slice(0, 20),
						sections,
					},
				},
			});
		} catch (error) {
			console.warn('Interactive list send failed, falling back to text:', error.response?.data || error.message);
			const fallbackLines = [payload.body, '', 'Reply:'];
			for (const section of sections) {
				fallbackLines.push(`- ${section.title}`);
				for (const row of section.rows) {
					fallbackLines.push(`  ${row.id}: ${row.title}${row.description ? ` — ${row.description}` : ''}`);
				}
			}
			return this.sendText(to, fallbackLines.join('\n'));
		}
	},

	async markAsRead(messageId) {
		if (!messageId) return null;
		return _postMessage({
			messaging_product: 'whatsapp',
			status: 'read',
			message_id: messageId,
		});
	},
};

module.exports = { MetaSender };
