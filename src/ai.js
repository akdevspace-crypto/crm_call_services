const { GoogleGenAI } = require('@google/genai');
require('dotenv').config();

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

async function generateCallSummary(transcript) {
  try {
    const prompt = `
    Analyze the following customer service call transcript for an ElderCare CRM:
    
    TRANSCRIPT:
    "${transcript}"
    
    Please provide a JSON response with the following strictly formatted fields:
    {
      "summary": "A concise 2-sentence summary of the interaction.",
      "actionItems": "A short comma separated list of tasks or follow-ups.",
      "sentiment": "POSITIVE, NEUTRAL, or NEGATIVE",
      "escalationRisk": "LOW, MEDIUM, or HIGH",
      "recommendations": "One sentence suggesting the next best action for the agent."
    }
    
    Respond ONLY with valid JSON.
    `;

    const response = await ai.models.generateContent({
      model: 'gemini-2.5-pro',
      contents: prompt,
      config: {
        responseMimeType: "application/json"
      }
    });

    const result = JSON.parse(response.text);
    return result;
  } catch (error) {
    console.error("AI Generation Error:", error);
    return {
      summary: "Failed to generate summary.",
      actionItems: "None",
      sentiment: "NEUTRAL",
      escalationRisk: "LOW",
      recommendations: "Review call recording manually."
    };
  }
}

async function generateCallSummaryFromAudio(audioUrl, isOutbound) {
  try {
    if (!audioUrl) throw new Error("No audio URL provided");
    
    console.log(`[AI] Fetching audio from ${audioUrl} for processing...`);
    const audioRes = await fetch(audioUrl);
    if (!audioRes.ok) throw new Error(`Failed to fetch audio: ${audioRes.statusText}`);
    
    const arrayBuffer = await audioRes.arrayBuffer();
    const base64Audio = Buffer.from(arrayBuffer).toString('base64');
    
    const prompt = `
    Analyze the following customer service call audio for an ElderCare CRM.
    The call is an ${isOutbound ? 'OUTBOUND' : 'INBOUND'} call.
    
    Please provide a JSON response with the following strictly formatted fields:
    {
      "summary": "A detailed chronological summary from call connected to end what they are speaking.",
      "actionItems": "A short comma separated list of tasks or follow-ups.",
      "sentiment": "POSITIVE, NEUTRAL, or NEGATIVE",
      "escalationRisk": "LOW, MEDIUM, or HIGH",
      "recommendations": "One sentence suggesting the next best action for the agent."
    }
    
    Respond ONLY with valid JSON.
    `;

    const response = await ai.models.generateContent({
      model: 'gemini-2.5-pro',
      contents: [
        {
          inlineData: {
            data: base64Audio,
            mimeType: 'audio/webm'
          }
        },
        prompt
      ],
      config: {
        responseMimeType: "application/json"
      }
    });

    const result = JSON.parse(response.text);
    return result;
  } catch (error) {
    console.error("AI Audio Processing Error:", error);
    return {
      summary: "Failed to generate summary from audio. " + error.message,
      actionItems: "None",
      sentiment: "NEUTRAL",
      escalationRisk: "LOW",
      recommendations: "Review call recording manually."
    };
  }
}

async function analyzeVoiceMessage(audioUrl) {
  try {
    if (!audioUrl) throw new Error("No audio URL provided");
    
    console.log(`[AI] Fetching voice message audio from ${audioUrl} for processing...`);
    
    const headers = {};
    if (process.env.META_ACCESS_TOKEN && audioUrl.includes('fbcdn.net')) {
      headers['Authorization'] = `Bearer ${process.env.META_ACCESS_TOKEN}`;
    }

    const audioRes = await fetch(audioUrl, { headers });
    if (!audioRes.ok) throw new Error(`Failed to fetch audio: ${audioRes.statusText}`);
    
    const arrayBuffer = await audioRes.arrayBuffer();
    const base64Audio = Buffer.from(arrayBuffer).toString('base64');
    
    const prompt = `
    Analyze the following customer voice message for an ElderCare CRM.
    
    Please provide a JSON response with the following strictly formatted fields:
    {
      "transcript": "The exact transcription of the customer's message in its original language.",
      "detectedLanguage": "The language spoken (e.g., 'English', 'Tamil', 'Hindi', etc.)",
      "translation": "The English translation of the message (if not English, otherwise same as transcript).",
      "aiIntent": "A short intent description (e.g., 'Plan Upgrade Inquiry', 'Emergency Assistance').",
      "aiResponse": "A suggested, helpful reply for the agent to send back to the customer. Keep it professional and empathetic."
    }
    
    Respond ONLY with valid JSON.
    `;

    const response = await ai.models.generateContent({
      model: 'gemini-2.5-pro',
      contents: [
        {
          inlineData: {
            data: base64Audio,
            mimeType: 'audio/mp4' // Usually mp4/aac or ogg for WhatsApp/IG
          }
        },
        prompt
      ],
      config: {
        responseMimeType: "application/json"
      }
    });

    const result = JSON.parse(response.text);
    return result;
  } catch (error) {
    console.error("Voice Message Analysis Error:", error);
    return {
      transcript: "Failed to transcribe audio.",
      detectedLanguage: "Unknown",
      translation: "",
      aiIntent: "Unknown",
      aiResponse: "I received a voice message but could not process it."
    };
  }
}

async function analyzeDocument(attachmentUrl, attachmentType) {
  try {
    if (!attachmentUrl) throw new Error("No attachment URL provided");
    
    console.log(`[AI] Fetching document from ${attachmentUrl} for processing...`);
    
    const headers = {};
    if (process.env.META_ACCESS_TOKEN && attachmentUrl.includes('fbcdn.net')) {
      headers['Authorization'] = `Bearer ${process.env.META_ACCESS_TOKEN}`;
    }

    const docRes = await fetch(attachmentUrl, { headers });
    if (!docRes.ok) throw new Error(`Failed to fetch document: ${docRes.statusText}`);
    
    const arrayBuffer = await docRes.arrayBuffer();
    const base64Doc = Buffer.from(arrayBuffer).toString('base64');
    
    const prompt = `
    Analyze the following customer document/image for an ElderCare CRM.
    
    Please extract any relevant information (Name, ID numbers, handwritten notes, invoices, health records, etc.) and provide a JSON response with the following strictly formatted fields:
    {
      "transcript": "A detailed extraction of all the text found in the document.",
      "aiIntent": "A short classification of the document type (e.g., 'Health Record', 'Invoice', 'ID Proof', 'Handwritten Note').",
      "aiResponse": "A suggested, helpful reply for the agent to send back acknowledging the receipt and contents of the document.",
      "translation": "English translation if the document is in another language, otherwise repeat the transcript.",
      "detectedLanguage": "The language of the document (e.g., 'English', 'Tamil')."
    }
    
    Respond ONLY with valid JSON.
    `;

    // Map attachment type to mime type
    let mimeType = 'image/jpeg';
    if (attachmentType === 'file' || attachmentUrl.endsWith('.pdf')) {
        mimeType = 'application/pdf';
    } else if (attachmentUrl.endsWith('.png')) {
        mimeType = 'image/png';
    }

    const response = await ai.models.generateContent({
      model: 'gemini-2.5-pro',
      contents: [
        {
          inlineData: {
            data: base64Doc,
            mimeType: mimeType
          }
        },
        prompt
      ],
      config: {
        responseMimeType: "application/json"
      }
    });

    const result = JSON.parse(response.text);
    return result;
  } catch (error) {
    console.error("Document Analysis Error:", error);
    return {
      transcript: "Failed to analyze document.",
      detectedLanguage: "Unknown",
      translation: "",
      aiIntent: "Unknown",
      aiResponse: "I received a document but could not process its contents."
    };
  }
}

module.exports = {
  generateCallSummary,
  generateCallSummaryFromAudio,
  analyzeVoiceMessage,
  analyzeDocument
};
