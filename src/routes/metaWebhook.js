const express = require('express');
const router = express.Router();
const prisma = require('../prisma');
const { enqueueInstagramEnrichment } = require('../queues/instagramEnrichment');
const { analyzeVoiceMessage, analyzeDocument } = require('../ai');

const VERIFY_TOKEN = process.env.META_VERIFY_TOKEN || 'my_instagram_verify_token';

// GET /webhook - Meta Webhook Verification
router.get(['/webhook', '/webhooks/meta'], (req, res) => {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];

  if (mode && token) {
    if (mode === 'subscribe' && token === VERIFY_TOKEN) {
      console.log('✅ META WEBHOOK VERIFIED');
      res.status(200).send(challenge);
    } else {
      console.error('❌ META WEBHOOK VERIFICATION FAILED: Token mismatch');
      res.sendStatus(403);
    }
  } else {
    res.sendStatus(400);
  }
});

// POST /webhook - Meta Event Receiver
router.post(['/webhook', '/webhooks/meta'], async (req, res) => {
  const body = req.body;
  const io = req.app.get('io');

  console.log('--- Incoming Meta Webhook ---');
  console.log(JSON.stringify(body, null, 2));

  // 1. Separate parsers based on object type
  if (body.object === 'instagram' || body.object === 'page') {
    try {
      for (const entry of body.entry) {
        // Some Instagram payloads use 'messaging', others use 'changes'
        let messagingEvents = entry.messaging || [];
        
        // If 'changes' exists, map it to the standard messaging format
        if (entry.changes && entry.changes.length > 0) {
          entry.changes.forEach(change => {
            if (change.value && change.value.message) {
              messagingEvents.push(change.value);
            }
          });
        }
        
        for (const webhookEvent of messagingEvents) {
          // Check if this is a message event
          if (webhookEvent.message) {
            const senderId = webhookEvent.sender.id;
            const recipientId = webhookEvent.recipient.id;
            const messageObj = webhookEvent.message;
            let text = messageObj.text || '';
            const messageId = messageObj.mid;
            const timestamp = webhookEvent.timestamp || Date.now();
            
            let attachmentType = null;
            let attachmentUrl = null;
            
            if (messageObj.attachments && messageObj.attachments.length > 0) {
              const attachment = messageObj.attachments[0];
              attachmentType = attachment.type; // 'audio', 'image', 'video', 'file'
              attachmentUrl = attachment.payload?.url || null;
              if (!text) {
                text = '[Attachment/Media]';
              }
            }

            const platform = body.object === 'instagram' ? 'INSTAGRAM' : 'MESSENGER';
            
            // Ignore echoes (messages sent by our own page/app)
            if (messageObj.is_echo) {
              console.log(`[Meta ${platform}] Ignored echo message: ${messageId}`);
              continue;
            }

            console.log(`[Meta ${platform}] Received message from ${senderId}: ${text} (Type: ${attachmentType})`);
            
            // Strictly use the Postgres ENUM (INSTAGRAM or MESSENGER)
            const channelStr = platform;
            
            // 2. Resolve Customer
            let customer = await prisma.customer.findFirst({ where: { phone: senderId } });
            if (!customer) {
              const defaultName = platform === 'INSTAGRAM' ? 'Instagram User (Pending Sync)' : `${platform} User ${senderId.substring(0, 5)}`;
              customer = await prisma.customer.create({
                data: { 
                  name: defaultName, 
                  phone: senderId,
                  platform: platform,
                  platformUserId: senderId
                }
              });
              console.log(`[DB] Created new customer: ${customer.id}`);
            } else if (!customer.platform || !customer.platformUserId) {
              customer = await prisma.customer.update({
                where: { id: customer.id },
                data: {
                  platform: platform,
                  platformUserId: senderId
                }
              });
            }

            // Enqueue Instagram profile enrichment if not yet enriched
            if (platform === 'INSTAGRAM' && !customer.profileEnriched) {
              enqueueInstagramEnrichment(customer.id, senderId).catch(err => {
                console.error('[Meta Webhook] Failed to enqueue Instagram enrichment:', err.message);
              });
            }

            // 3. Resolve Conversation
            let conversation = await prisma.conversation.findFirst({
              where: { customerId: customer.id, channel: channelStr, status: 'OPEN' }
            });

            if (!conversation) {
              conversation = await prisma.conversation.create({
                data: {
                  customerId: customer.id,
                  channel: channelStr,
                  priority: 'NORMAL',
                  unreadCount: 0
                }
              });
              console.log(`[DB] Created new conversation: ${conversation.id}`);
            }

            // 4. Save Message
            let savedMessage = await prisma.message.create({
              data: {
                conversationId: conversation.id,
                senderType: 'CUSTOMER',
                content: text,
                status: 'DELIVERED',
                attachmentType: attachmentType,
                attachmentUrl: attachmentUrl
              }
            });

            // 5. Update Conversation Unread Count
            const updatedConv = await prisma.conversation.update({
              where: { id: conversation.id },
              data: { 
                unreadCount: { increment: 1 },
                updatedAt: new Date()
              },
              include: { customer: true }
            });

            // 6. Emit Realtime Events
            if (io) {
              const socketPayload = { 
                conversation: updatedConv, 
                message: savedMessage, 
                customer: customer 
              };

              console.log('📡 => Emitting Socket.io event: new_message', JSON.stringify(socketPayload.message.content));

              // Standard generic event (handles UI injection)
              io.emit('new_message', socketPayload);
              
              // Platform specific events requested by user
              if (platform === 'INSTAGRAM') {
                console.log('📡 => Emitting Socket.io event: new_instagram_message');
                io.emit('new_instagram_message', socketPayload);
              } else {
                console.log('📡 => Emitting Socket.io event: new_messenger_message');
                io.emit('new_messenger_message', socketPayload);
              }
            }

            // Voice Processing (Background Task)
            if (attachmentType === 'audio' || attachmentType === 'voice') {
              (async () => {
                try {
                  console.log(`[Meta Webhook] Triggering async voice processing for ${savedMessage.id}`);
                  
                  // 1. Send immediate automated reply
                  let systemMsg = await prisma.message.create({
                    data: {
                      conversationId: conversation.id,
                      senderType: 'SYSTEM',
                      content: "Thank you for your voice message. I'm analysing it now. Please wait a moment.",
                      status: 'SENT'
                    }
                  });
                  if (io) {
                    io.emit('new_message', { conversation: updatedConv, message: systemMsg, customer: customer });
                  }
                  
                  // 2. Process audio with Gemini
                  const analysis = await analyzeVoiceMessage(attachmentUrl);
                  
                  // 3. Update original message with transcription
                  savedMessage = await prisma.message.update({
                    where: { id: savedMessage.id },
                    data: {
                      transcript: analysis.transcript,
                      translation: analysis.translation,
                      detectedLanguage: analysis.detectedLanguage,
                      aiIntent: analysis.aiIntent,
                      aiResponse: analysis.aiResponse
                    }
                  });
                  if (io) {
                    io.emit('new_message', { conversation: updatedConv, message: savedMessage, customer: customer });
                  }
                  
                  // 4. Send AI Suggested Reply
                  if (analysis.aiResponse) {
                    let aiSuggestedMsg = await prisma.message.create({
                      data: {
                        conversationId: conversation.id,
                        senderType: 'SYSTEM',
                        content: analysis.aiResponse,
                        status: 'SENT',
                        isAiSuggested: true
                      }
                    });
                    if (io) {
                      io.emit('new_message', { conversation: updatedConv, message: aiSuggestedMsg, customer: customer });
                    }
                  }
                } catch (error) {
                  console.error('[Meta Webhook] Voice processing failed:', error);
                }
              })();
            } else if (attachmentType === 'image' || attachmentType === 'file') {
              // Document Processing (Background Task)
              (async () => {
                try {
                  console.log(`[Meta Webhook] Triggering async document processing for ${savedMessage.id}`);
                  
                  // 1. Send immediate automated reply
                  let systemMsg = await prisma.message.create({
                    data: {
                      conversationId: conversation.id,
                      senderType: 'SYSTEM',
                      content: "Thank you for the document. I'm scanning it now. Please wait a moment.",
                      status: 'SENT'
                    }
                  });
                  if (io) {
                    io.emit('new_message', { conversation: updatedConv, message: systemMsg, customer: customer });
                  }
                  
                  // 2. Process document with Gemini Vision
                  const analysis = await analyzeDocument(attachmentUrl, attachmentType);
                  
                  // 3. Update original message with extracted data
                  savedMessage = await prisma.message.update({
                    where: { id: savedMessage.id },
                    data: {
                      transcript: analysis.transcript,
                      translation: analysis.translation,
                      detectedLanguage: analysis.detectedLanguage,
                      aiIntent: analysis.aiIntent,
                      aiResponse: analysis.aiResponse
                    }
                  });
                  if (io) {
                    io.emit('new_message', { conversation: updatedConv, message: savedMessage, customer: customer });
                  }
                  
                  // 4. Send AI Suggested Reply based on the document
                  if (analysis.aiResponse) {
                    let aiSuggestedMsg = await prisma.message.create({
                      data: {
                        conversationId: conversation.id,
                        senderType: 'SYSTEM',
                        content: analysis.aiResponse,
                        status: 'SENT',
                        isAiSuggested: true
                      }
                    });
                    if (io) {
                      io.emit('new_message', { conversation: updatedConv, message: aiSuggestedMsg, customer: customer });
                    }
                  }
                } catch (error) {
                  console.error('[Meta Webhook] Document processing failed:', error);
                }
              })();
            }
          }
        }
      }
      res.status(200).send('EVENT_RECEIVED');
    } catch (err) {
      console.error('❌ Failed to process Meta webhook:', err);
      // Meta expects 200 even on processing errors to stop retrying unless we specifically want a retry
      res.status(200).send('EVENT_RECEIVED');
    }
  } else {
    // Return a '404 Not Found' if event is not from a page subscription
    res.sendStatus(404);
  }
});

module.exports = router;
