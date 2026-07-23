'use strict';

const express = require('express');
const { IntentRouter } = require('./intentRouter');
const { MetaSender } = require('./metaSender');

const router = express.Router();

router.get('/webhook', (req, res) => {
	const mode = req.query['hub.mode'];
	const token = req.query['hub.verify_token'];
	const challenge = req.query['hub.challenge'];

	if (mode !== 'subscribe' || !challenge) {
		return res.sendStatus(400);
	}

	if (token !== process.env.META_VERIFY_TOKEN) {
		return res.sendStatus(403);
	}

	return res.status(200).send(challenge);
});

router.post('/webhook', async (req, res) => {
	res.sendStatus(200);

	try {
		const entries = req.body?.entry || [];

		for (const entry of entries) {
			for (const change of (entry.changes || [])) {
				const value = change.value || {};
				const messages = value.messages || [];

				for (const message of messages) {
					console.log('📨 WhatsApp inbound:', {
						from: message?.from,
						type: message?.type,
						id: message?.id,
					});

					if (message?.type === 'audio') {
						await _safeSendText(
							message.from,
							'Audio notes abhi supported nahi hain. Kripya text me message bhejiye.'
						);
						continue;
					}

					const normalized = await _normalizeMessage(message);
					if (!normalized?.from || !normalized?.text) {
						if (message?.type === 'audio') {
							await _safeSendText(
								message.from,
								'Audio note process nahi ho paya. Kripya text me message bhejiye.'
							);
						}
						continue;
					}

					if (normalized.messageId) {
						try {
							await MetaSender.markAsRead(normalized.messageId);
						} catch (err) {
							console.error('markAsRead failed:', err.response?.data || err.message);
						}
					}

					try {
						await IntentRouter.route(normalized);
					} catch (err) {
						console.error('intent routing failed:', err.response?.data || err.message);
						await _safeSendText(
							normalized.from,
							'Abhi thodi dikkat ho rahi hai. Kripya 1 minute baad dobara try karein ya menu bhejein.'
						);
					}
				}
			}
		}
	} catch (err) {
		console.error('meta webhook processing error:', err.response?.data || err.message);
	}
});

async function _safeSendText(to, body) {
	try {
		await MetaSender.sendText(to, body);
	} catch (err) {
		console.error('safeSendText failed:', err.response?.data || err.message);
	}
}

async function _normalizeMessage(message) {
	const from = message?.from;
	const messageId = message?.id;
	const type = message?.type;

	if (!from || !type) return null;

	if (type === 'text') {
		return {
			from,
			messageId,
			type,
			text: message.text?.body || '',
		};
	}

	if (type === 'interactive') {
		const interactive = message.interactive || {};

		if (interactive.type === 'button_reply' && interactive.button_reply) {
			return {
				from,
				messageId,
				type,
				text: interactive.button_reply.id || interactive.button_reply.title || '',
			};
		}

		if (interactive.type === 'list_reply' && interactive.list_reply) {
			return {
				from,
				messageId,
				type,
				text: interactive.list_reply.id || interactive.list_reply.title || '',
			};
		}
	}

	if (type === 'button' && message.button?.payload) {
		return {
			from,
			messageId,
			type,
			text: message.button.payload,
		};
	}

	return null;
}

module.exports = router;
