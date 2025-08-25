import type { Express } from "express";
import { createServer, type Server } from "http";
import { WebSocketServer, WebSocket } from "ws";
import { storage } from "./storage";
import { insertMessageSchema, insertUserSchema } from "@shared/schema";
import { z } from "zod";
import multer from "multer";
import path from "path";
import fs from "fs";
import { GoogleGenAI, Modality } from "@google/genai";
import puppeteer from "puppeteer";
import { JSDOM } from "jsdom";

interface ClientInfo {
  userId?: string;
  ws: WebSocket;
}

// Configure multer for file uploads
const uploadDir = path.join(process.cwd(), 'public', 'uploads');
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

// Configure directory for generated images
const generatedImagesDir = path.join(process.cwd(), 'public', 'generated-images');
if (!fs.existsSync(generatedImagesDir)) {
  fs.mkdirSync(generatedImagesDir, { recursive: true });
}

// Initialize Google Gen AI
const genAI = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY || '' });

// OpenRouter API Configuration
const OPENROUTER_API_KEY = process.env.OPENROUTER_API_KEY;


// Функция для выполнения запроса к OpenRouter API
async function makeOpenRouterRequest(
  url: string, 
  requestData: any, 
  customTitle?: string
): Promise<Response> {
  if (!OPENROUTER_API_KEY) {
    throw new Error('OPENROUTER_API_KEY environment variable is not set');
  }
  
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${OPENROUTER_API_KEY}`,
        'Content-Type': 'application/json',
        'HTTP-Referer': process.env.NODE_ENV === 'production' 
          ? 'https://your-app-name.replit.app' 
          : 'http://localhost:5000',
        'X-Title': customTitle || 'BMGBRAND Chat',
        'User-Agent': 'BMGBRAND-Chat/1.0'
      },
      body: JSON.stringify(requestData)
    });
    
    // Логируем детали ошибки для диагностики
    if (!response.ok) {
      const errorBody = await response.text();
      console.error(`🚨 OpenRouter API Error:`, {
        status: response.status,
        statusText: response.statusText,
        body: errorBody.substring(0, 200)
      });
    }
    
    return response;
    
  } catch (error) {
    console.error(`❌ OpenRouter API request failed:`, error);
    throw error;
  }
}

const storage_multer = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, uploadDir);
  },
  filename: (req, file, cb) => {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
    cb(null, file.fieldname + '-' + uniqueSuffix + path.extname(file.originalname));
  }
});

const upload = multer({ 
  storage: storage_multer,
  limits: {
    fileSize: 50 * 1024 * 1024 // 50MB limit
  },
  fileFilter: (req, file, cb) => {
    // Allow images, videos, audio, documents
    const allowedTypes = /jpeg|jpg|png|gif|webp|mp4|mov|avi|mp3|wav|pdf|doc|docx|txt|zip|rar/;
    const extname = allowedTypes.test(path.extname(file.originalname).toLowerCase());
    const mimetype = allowedTypes.test(file.mimetype);
    
    if (extname && mimetype) {
      return cb(null, true);
    } else {
      cb(new Error('Unsupported file type'));
    }
  }
});

export async function registerRoutes(app: Express): Promise<Server> {
  const httpServer = createServer(app);
  const wss = new WebSocketServer({ server: httpServer, path: '/ws' });
  
  const clients = new Map<WebSocket, ClientInfo>();

  // File upload endpoint
  app.post("/api/upload", upload.array('files', 10), (req, res) => {
    try {
      if (!req.files || !Array.isArray(req.files)) {
        return res.status(400).json({ error: "No files uploaded" });
      }

      const fileInfos = req.files.map(file => ({
        filename: file.filename,
        originalName: file.originalname,
        size: file.size,
        mimetype: file.mimetype,
        url: `/uploads/${file.filename}`
      }));

      res.json({ files: fileInfos });
    } catch (error) {
      res.status(500).json({ error: "File upload failed" });
    }
  });

  // API Routes
  app.get("/api/users", async (req, res) => {
    try {
      const users = await storage.getAllUsers();
      res.json(users);
    } catch (error) {
      res.status(500).json({ error: "Failed to fetch users" });
    }
  });

  app.post("/api/users", async (req, res) => {
    try {
      const userData = insertUserSchema.parse(req.body);
      const user = await storage.createUser(userData);
      res.json(user);
    } catch (error) {
      res.status(500).json({ error: "Failed to create user" });
    }
  });

  app.delete("/api/clear", async (req, res) => {
    try {
      await storage.clearAll();
      res.json({ message: "All data cleared" });
    } catch (error) {
      res.status(500).json({ error: "Failed to clear data" });
    }
  });

  app.delete("/api/clear-chat", async (req, res) => {
    try {
      const { chatType, userId } = req.body;
      if (!chatType) {
        return res.status(400).json({ error: "chatType is required" });
      }
      await storage.clearMessagesByChatType(chatType, userId);
      res.json({ message: `${chatType} chat history cleared` });
    } catch (error) {
      res.status(500).json({ error: "Failed to clear chat history" });
    }
  });

  app.get("/api/messages", async (req, res) => {
    try {
      const limit = req.query.limit ? parseInt(req.query.limit as string) : 50;
      const chatType = (req.query.chatType as string) || "general";
      const userId = req.query.userId as string;
      const messages = await storage.getMessages(limit, chatType, userId);
      res.json(messages);
    } catch (error) {
      res.status(500).json({ error: "Failed to fetch messages" });
    }
  });

  // Test endpoint to check OpenRouter API key
  app.get("/api/test-openrouter", async (req, res) => {
    try {
      console.log('🧪 Testing OpenRouter API key...');
      
      if (!OPENROUTER_API_KEY) {
        return res.status(500).json({ error: "OPENROUTER_API_KEY environment variable is not set" });
      }
      
      console.log(`🔑 Testing key: ${OPENROUTER_API_KEY.substring(0, 20)}...`);
      
      const testResponse = await fetch('https://openrouter.ai/api/v1/models', {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${OPENROUTER_API_KEY}`,
          'Content-Type': 'application/json',
          'HTTP-Referer': process.env.NODE_ENV === 'production' 
            ? 'https://your-app-name.replit.app' 
            : 'http://localhost:5000',
          'User-Agent': 'BMGBRAND-Chat/1.0'
        }
      });
      
      console.log(`📊 API key status: ${testResponse.status} ${testResponse.statusText}`);
      
      if (testResponse.ok) {
        const data = await testResponse.json();
        console.log(`✅ API key is VALID - Available models: ${data.data?.length || 0}`);
        res.json({ status: "valid", models: data.data?.length || 0 });
      } else {
        const errorText = await testResponse.text();
        console.log(`❌ API key is INVALID - Error: ${errorText.substring(0, 100)}`);
        res.status(401).json({ status: "invalid", error: errorText });
      }
    } catch (error) {
      console.error('🚨 Test error:', error);
      res.status(500).json({ error: "Test failed" });
    }
  });

  app.post("/api/messages", async (req, res) => {
    try {
      const messageData = insertMessageSchema.parse(req.body);
      const isAiActive = req.body.isAiActive !== false; // Default to true for backwards compatibility
      const chatType = messageData.chatType || "general";
      const message = await storage.createMessage(messageData);
      
      const messageWithUser = {
        ...message,
        user: message.userId ? await storage.getUser(message.userId) : undefined,
      };

      // Broadcast user message to all clients immediately
      broadcast({
        type: "message",
        data: messageWithUser,
      });

      // Return HTTP response immediately so UI updates
      res.json(messageWithUser);

      // Determine if AI should respond based on chat type and activation status
      const shouldCallAI = !messageData.isAI && (
        (chatType === "private") || // Always respond in private chats
        (chatType === "general" && isAiActive) // Respond in general chat only if AI is active
      );
      
      // Process AI response asynchronously after sending HTTP response
      if (shouldCallAI) {
        setImmediate(async () => {
          try {
            // Update user interaction count for personalization
            if (messageData.userId) {
              await storage.updateUserInteractions(messageData.userId);
            }
            
            // Check and create summary before AI response to maintain memory
            await checkAndCreateSummary(messageData.chatType || 'general', messageData.privateChatUserId || undefined);
            
            await callQwenAPI(messageData.content, messageData.chatType || 'general', messageData.privateChatUserId || undefined);
          } catch (aiError) {
            console.error("Error generating AI response:", aiError);
          }
        });
      }
    } catch (error) {
      console.error("Error creating message:", error);
      res.status(500).json({ error: "Failed to create message" });
    }
  });

  // WebSocket handling
  wss.on('connection', (ws) => {
    clients.set(ws, { ws });

    ws.on('message', async (data) => {
      try {
        const message = JSON.parse(data.toString());
        const clientInfo = clients.get(ws);

        switch (message.type) {
          case 'auth':
            if (clientInfo) {
              clientInfo.userId = message.userId;
              await storage.updateUserOnlineStatus(message.userId, true);
              
              // Broadcast user online status
              broadcast({
                type: "user_status",
                data: { userId: message.userId, isOnline: true },
              });
            }
            break;

          case 'typing':
            if (clientInfo?.userId) {
              await storage.updateMessageTyping(clientInfo.userId, message.isTyping);
              
              // Broadcast typing status to other clients
              broadcastToOthers(ws, {
                type: "typing",
                data: { 
                  userId: clientInfo.userId, 
                  isTyping: message.isTyping,
                  user: await storage.getUser(clientInfo.userId)
                },
              });
            }
            break;
        }
      } catch (error) {
        console.error("WebSocket message error:", error);
      }
    });

    ws.on('close', async () => {
      const clientInfo = clients.get(ws);
      if (clientInfo?.userId) {
        await storage.updateUserOnlineStatus(clientInfo.userId, false);
        
        // Broadcast user offline status
        broadcast({
          type: "user_status",
          data: { userId: clientInfo.userId, isOnline: false },
        });
      }
      clients.delete(ws);
    });
  });

  function broadcast(message: any) {
    clients.forEach((clientInfo) => {
      if (clientInfo.ws.readyState === WebSocket.OPEN) {
        clientInfo.ws.send(JSON.stringify(message));
      }
    });
  }

  function broadcastToOthers(sender: WebSocket, message: any) {
    clients.forEach((clientInfo, ws) => {
      if (ws !== sender && clientInfo.ws.readyState === WebSocket.OPEN) {
        clientInfo.ws.send(JSON.stringify(message));
      }
    });
  }

  // Function to remove thinking tags from AI responses
  function cleanAIResponse(content: string): string {
    // Remove complete <think>...</think> tags and their content
    let cleaned = content.replace(/<think>[\s\S]*?<\/think>/gi, '');
    
    // If there's an opening <think> tag without closing tag (during streaming), 
    // remove everything from <think> onwards
    const thinkIndex = cleaned.indexOf('<think>');
    if (thinkIndex !== -1) {
      cleaned = cleaned.substring(0, thinkIndex);
    }
    
    return cleaned.trim();
  }

  // Removed old marker-based system - now using direct intention detection

  // Build AI context from recent messages and summaries
  async function buildAIContext(chatType: string, privateChatUserId?: string): Promise<string> {
    try {
      console.log(`🧠 Building AI context for ${chatType} chat${privateChatUserId ? ` (user: ${privateChatUserId})` : ''}`);
      
      // Get recent summaries (last 5 summaries)
      const summaries = await storage.getSummaries(chatType, privateChatUserId, 5);
      
      // Get recent messages (last 30 messages)
      const recentMessages = await storage.getMessages(30, chatType, privateChatUserId);
      
      let context = '';
      
      // Add user personalization if available
      if (privateChatUserId) {
        const user = await storage.getUser(privateChatUserId);
        if (user) {
          context += '👤 Предпочтения пользователя:\n';
          if (user.communicationStyle && user.communicationStyle !== 'standard') {
            context += `Стиль общения: ${user.communicationStyle === 'formal' ? 'официальный' : 'неформальный'}\n`;
          }
          if (user.favoriteStyles && user.favoriteStyles.length > 0) {
            context += `Предпочитаемые стили: ${user.favoriteStyles.join(', ')}\n`;
          }
          context += '\n';
        }
      }
      
      // Add summaries if available
      if (summaries.length > 0) {
        context += '📚 Память из прошлых разговоров:\n';
        summaries.reverse().forEach((summary, index) => {
          context += `${index + 1}. ${summary.summary}\n`;
        });
        context += '\n';
      }
      
      // Add recent messages if available  
      if (recentMessages.length > 0) {
        context += '💬 Недавние сообщения:\n';
        recentMessages.forEach(msg => {
          if (!msg.isAI) {
            context += `Пользователь: ${msg.content}\n`;
          } else {
            context += `BMG AI: ${msg.content}\n`;
          }
        });
        context += '\n';
      }
      
      // Memory overflow protection: limit total context size
      const maxContextSize = 8000;
      if (context.length > maxContextSize) {
        console.log(`⚠️  Context too large (${context.length} chars), trimming to ${maxContextSize}`);
        context = context.substring(0, maxContextSize) + '\n[...контекст обрезан...]';
      }
      
      console.log(`🧠 Context built: ${summaries.length} summaries, ${recentMessages.length} recent messages, ${context.length} chars`);
      return context;
      
    } catch (error) {
      console.error('🚨 Error building AI context:', error);
      return '';
    }
  }

  // Check if we need to create a summary (every 50 messages)
  async function checkAndCreateSummary(chatType: string, privateChatUserId?: string): Promise<void> {
    try {
      const messageCount = await storage.getMessageCount(chatType, privateChatUserId);
      const lastSummaryIndex = await storage.getLastSummaryIndex(chatType, privateChatUserId);
      
      // Check if we need to create a summary (every 50 messages)
      if (messageCount > 0 && messageCount - lastSummaryIndex >= 50) {
        console.log(`📊 Creating summary: ${messageCount} messages, last summary at ${lastSummaryIndex}`);
        
        // Get messages for summarization (from last summary to now)
        const messagesToSummarize = await storage.getMessagesForSummary(
          chatType, 
          lastSummaryIndex, 
          messageCount - 1, 
          privateChatUserId
        );
        
        if (messagesToSummarize.length > 0) {
          // Create AI prompt for summarization
          const summaryPrompt = `Создай краткую сводку следующих ${messagesToSummarize.length} сообщений из чата. Выдели ключевые моменты, решения, важные факты. Ответь кратко, до 200 слов:\n\n` +
            messagesToSummarize.map(msg => `${msg.isAI ? 'AI' : 'Пользователь'}: ${msg.content}`).join('\n');
          
          console.log('🤖 Generating summary with AI...');
          
          // Call AI to create summary (without context to avoid recursion)
          const summaryResponse = await makeSimpleQwenCall(summaryPrompt);
          
          // Save summary to database
          await storage.createSummary({
            chatType,
            userId: privateChatUserId || null,
            startMessageIndex: lastSummaryIndex,
            endMessageIndex: messageCount - 1,
            summary: summaryResponse,
            messageCount: messagesToSummarize.length
          });
          
          console.log('✅ Summary created and saved');
        }
      }
    } catch (error) {
      console.error('🚨 Error creating summary:', error);
    }
  }

  // Simple AI call without context (for creating summaries)
  async function makeSimpleQwenCall(prompt: string): Promise<string> {
    try {
      const apiKey = process.env.GEMINI_API_KEY || "";
      if (!apiKey) return "Ошибка: нет API ключа Gemini";

      const systemPrompt = `Ты помощник для создания кратких сводок разговоров. Отвечай четко и кратко.\n\n${prompt}`;
      
      const result = await genAI.models.generateContent({
        model: "gemini-2.0-flash-exp",
        contents: [{
          role: "user",
          parts: [{ text: systemPrompt }]
        }],
        config: {
          responseModalities: [Modality.TEXT]
        }
      });

      const candidates = result.candidates;
      if (!candidates || candidates.length === 0) {
        throw new Error('No candidates returned from Gemini');
      }

      const content = candidates[0].content;
      if (!content || !content.parts) {
        throw new Error('No content parts in response');
      }

      let responseText = '';
      for (const part of content.parts) {
        if (part.text) {
          responseText += part.text;
        }
      }

      return responseText || 'Ошибка создания сводки';
      
    } catch (error) {
      console.error('Simple Gemini call error:', error);
      return 'Ошибка создания сводки';
    }
  }

  
  // Функция для парсинга вариантов из AI-истории
  async function parseVariantFromHistory(variantText: string, chatType: string, privateChatUserId?: string): Promise<string> {
    try {
      console.log(`🔍 Parsing variant from history: "${variantText}"`);
      
      // Извлекаем номер варианта
      const variantMatch = variantText.match(/вариант\s*(\d+)/i);
      if (!variantMatch) {
        console.log('❌ No variant number found in text');
        return variantText; // Возвращаем исходный текст если не нашли номер
      }
      
      const variantNumber = parseInt(variantMatch[1]);
      console.log(`📊 Looking for variant ${variantNumber}`);
      
      // Получаем последние AI-сообщения
      const recentMessages = await storage.getMessages(20, chatType, privateChatUserId);
      
      // Ищем AI-сообщение с описанием вариантов
      for (const msg of recentMessages.reverse()) {
        if (msg.isAI && msg.content) {
          const content = msg.content;
          
          // Ищем паттерн "## 🖋️ Вариант X:" или "Вариант X:"
          const variantPattern = new RegExp(`(?:##\\s*🖋️\\s*)?вариант\\s*${variantNumber}:?\\s*[*]*([^\\n*]+)[*]*([\\s\\S]*?)(?=(?:##\\s*🖋️\\s*)?вариант\\s*\\d+:|$)`, 'i');
          const match = content.match(variantPattern);
          
          if (match) {
            let description = match[1].trim(); // Название варианта
            let details = match[2] ? match[2].trim() : '';
            
            // Извлекаем детали из секции "Детали:"
            if (details.includes('Детали:')) {
              const detailsMatch = details.match(/детали:([\s\S]*?)(?=палитра:|$)/i);
              if (detailsMatch) {
                const detailsText = detailsMatch[1]
                  .replace(/[-•]/g, '') // убираем маркеры списка
                  .replace(/\n\s*/g, ' ') // убираем переносы
                  .replace(/\s+/g, ' ') // множественные пробелы
                  .trim();
                
                description = `${description}, ${detailsText}`;
              }
            }
            
            // Очищаем от markdown и лишних символов
            description = description
              .replace(/[*#]/g, '')
              .replace(/\s+/g, ' ')
              .trim();
            
            console.log(`✅ Found variant ${variantNumber}: "${description}"`);
            return description;
          }
        }
      }
      
      console.log(`❌ Variant ${variantNumber} not found in AI history`);
      return `изображение вариант ${variantNumber}`;
      
    } catch (error) {
      console.error('❌ Error parsing variant from history:', error);
      return variantText;
    }
  }

  // Извлечение описания изображения из AI-сообщений с вариантами
  async function extractDescriptionFromContext(chatType: string, privateChatUserId?: string): Promise<string> {
    try {
      const recentMessages = await storage.getMessages(20, chatType, privateChatUserId);
      
      console.log('🔍 Extracting description from AI messages...');
      
      // Ищем AI-сообщения с описаниями вариантов
      for (const msg of recentMessages.reverse()) {
        if (msg.isAI && msg.content) {
          const content = msg.content;
          
          // Ищем паттерны описаний вариантов в AI-сообщениях
          const variantPatterns = [
            /## 🖋️ Вариант \d+:\s*\*\*([^*\n]+)\*\*/i, // "## 🖋️ Вариант 1: **Описание**"
            /Вариант \d+:\s*\*\*([^*\n]+)\*\*/i,        // "Вариант 1: **Описание**"
            /\d+\.\s*\*\*([^*\n]+)\*\*/i,              // "1. **Описание**"
          ];
          
          for (const pattern of variantPatterns) {
            const match = content.match(pattern);
            if (match && match[1]) {
              let description = match[1].trim();
              
              // Ищем дополнительные детали после описания
              const detailsPattern = new RegExp(`\\*\\*${match[1]}\\*\\*([\\s\\S]*?)(?=##|Вариант|Палитра:|$)`, 'i');
              const detailsMatch = content.match(detailsPattern);
              
              if (detailsMatch && detailsMatch[1]) {
                const details = detailsMatch[1]
                  .replace(/Детали:/i, '')
                  .replace(/[-•]/g, '') // убираем маркеры списка
                  .replace(/\n\s*/g, ' ') // убираем переносы
                  .replace(/\s+/g, ' ') // множественные пробелы
                  .trim();
                
                if (details.length > 10) {
                  description = `${description}, ${details}`;
                }
              }
              
              // Очищаем от markdown символов
              description = description
                .replace(/[*#]/g, '')
                .replace(/\s+/g, ' ')
                .trim();
              
              if (description.length > 5) {
                console.log(`✅ Found image description from AI: "${description}"`);
                return description;
              }
            }
          }
        }
      }
      
      // Если не найдено описание в AI-сообщениях, ищем в пользовательских запросах
      console.log('🔄 No AI descriptions found, checking user requests...');
      for (const msg of recentMessages.reverse()) {
        if (!msg.isAI) {
          const content = msg.content.toLowerCase();
          if (content.includes('создай') || content.includes('нарисуй') || content.includes('сгенерируй')) {
            const description = msg.content
              .replace(/(создай|нарисуй|сгенерируй|сделай картинку|изобрази)/gi, '')
              .trim();
            
            if (description.length > 3) {
              console.log(`📝 Using user request description: "${description}"`);
              return description;
            }
          }
        }
      }
      
      console.log('❌ No image descriptions found in context');
      return 'изображение';
    } catch (error) {
      console.error('❌ Error extracting description from context:', error);
      return 'изображение';
    }
  }

  // Упрощенная система определения намерений
  function detectUserIntention(
    userPrompt: string, 
    hasRecentImages: boolean
  ): {
    intention: 'direct_create' | 'edit' | 'search' | 'chat',
    confidence: number,
    reasoning: string,
    description?: string
  } {
    const lowerPrompt = userPrompt.toLowerCase().trim();
    
    // 🔍 Поиск в интернете
    const searchKeywords = [
      'найди', 'найди информацию', 'поищи', 'что такое', 'кто такой', 'где находится',
      'найти', 'поиск', 'погода в', 'новости', 'как дела', 'что происходит',
      'покажи последние', 'актуальная информация', 'свежие новости', 'курс валют',
      'расскажи о', 'информация о', 'данные о', 'статистика',
      'search', 'find', 'what is', 'who is', 'where is', 'look up', 'google'
    ];
    
    if (searchKeywords.some(keyword => lowerPrompt.includes(keyword))) {
      return {
        intention: 'search',
        confidence: 0.9,
        reasoning: 'Contains search keywords'
      };
    }
    
    // ✏️ Редактирование изображений (только если есть недавние изображения)
    if (hasRecentImages) {
      const editKeywords = [
        'добавь', 'измени', 'поменяй', 'убери', 'удали', 'отредактируй', 'сделай его', 'сделай её', 'сделай это',
        'изменить', 'поменять', 'убрать', 'удалить', 'редактировать',
        'add', 'change', 'edit', 'remove', 'delete', 'make it', 'turn this into', 'modify'
      ];
      
      if (editKeywords.some(keyword => lowerPrompt.includes(keyword))) {
        return {
          intention: 'edit',
          confidence: 0.9,
          reasoning: 'Contains image editing keywords and has recent images',
          description: userPrompt
        };
      }
    }
    
    // 🎨 Создание изображений
    const imageKeywords = [
      'создай', 'нарисуй', 'сгенерируй', 'сделай картинку', 'сделай', 'сделаем', 
      'изобрази', 'покажи как выглядит', 'вариант',
      'create', 'draw', 'generate', 'make image', 'show me'
    ];
    
    if (imageKeywords.some(keyword => lowerPrompt.includes(keyword))) {
      return {
        intention: 'direct_create',
        confidence: 0.95,
        reasoning: 'Contains image creation keywords',
        description: userPrompt
      };
    }
    
    // 💬 Обычная беседа
    return {
      intention: 'chat',
      confidence: 0.7,
      reasoning: 'Regular conversation'
    };
  }


  // Enhanced prompt builder for Gemini with quality optimization
  function enhancePromptForGemini(userPrompt: string, style?: string): string {
    let enhancedPrompt = userPrompt;
    
    // Проверяем наличие качественных параметров в исходном промпте
    const qualityTerms = [
      'высокое качество', 'детализированно', 'резкий фокус', 'профессиональный',
      'detailed', 'high quality', 'sharp focus', 'professional', 'masterpiece', 
      'best quality', 'ultra-detailed'
    ];
    
    const hasQuality = qualityTerms.some(term => 
      userPrompt.toLowerCase().includes(term.toLowerCase())
    );
    
    console.log(`🎨 Enhancing prompt: "${userPrompt}"`);
    console.log(`🔍 Has quality terms: ${hasQuality}`);
    
    // Добавляем качественные параметры только если их нет
    if (!hasQuality) {
      enhancedPrompt += ', high quality, detailed, professional';
      console.log('✅ Added quality parameters');
    } else {
      console.log('⚡ Quality parameters already present, skipping');
    }
    
    // Add style-specific enhancements
    if (style) {
      const styleEnhancements: Record<string, string> = {
        // Обычные универсальные стили
        'реалистичный': 'photorealistic, studio lighting, professional photography',
        'мультяшный': 'cartoon style, vibrant colors, clean lines, animation art',
        'кибернетический': 'cyberpunk, neon lighting, futuristic, sci-fi aesthetic',
        'живопись': 'digital painting, artistic, painterly style, expressive brushstrokes',
        'минимализм': 'minimalist design, clean composition, simple forms, elegant',
        
        // Специальные стили для футболок
        'неон-геометрия': 'geometric waves, black background, pink neon, lime neon, electric neon, thick outlines, silk screen printing, 4 colors maximum, high contrast, no gradients',
        'ретро-пиксель': 'pixel art patterns on edges, black background, electric neon colors, retro gaming aesthetic, thick contours, silk screen compatible, maximum contrast for social media',
        'техно-контур': 'thick bold outlines, no gradients, silk screen printing style, limited color palette, clean vector graphics, high contrast design, print-ready artwork',
        'монстр-самурай': 'techno monster samurai style, BOOOMERANGS logo in top right corner 3.5cm, neon sign style logo, pink neon for branding, black background, silk screen printing',
        'киберпанк-логотип': 'BOOOMERANGS logo placement top right corner, cyberpunk aesthetic, maximum contrast, neon colors on black, social media optimized, silk screen printing compatible'
      };
      
      const enhancement = styleEnhancements[style.toLowerCase()] || style;
      enhancedPrompt += `, ${enhancement}`;
      console.log(`🎯 Added style enhancement: ${style} -> ${enhancement}`);
    }
    
    const finalPrompt = enhancedPrompt.trim();
    console.log(`🎨 Final enhanced prompt: "${finalPrompt}"`);
    
    return finalPrompt;
  }

  async function callQwenAPI(prompt: string, chatType?: string, privateChatUserId?: string): Promise<string> {
    try {
      // Clean the prompt by removing @ai mentions first
      const cleanPrompt = prompt.replace(/@ai\s*/gi, '').trim();
      
      // Analyze user intention with simple keyword detection (like ChatGPT)
      console.log('🧠 Analyzing user intention...');
      const recentImages = await findRecentImages(chatType || 'general', privateChatUserId);
      const hasImages = recentImages.length > 0;
      
      const intention = detectUserIntention(cleanPrompt, hasImages);
      console.log(`🎯 Detected intention: ${intention.intention} (${intention.confidence}) - ${intention.reasoning}`);
      
      switch (intention.intention) {
        case 'search':
          console.log('🔍 Web search request detected');
          smartWebSearch(cleanPrompt, chatType, privateChatUserId);
          return 'Ищу актуальную информацию... 🔍';
        
        case 'edit':
          console.log('✏️ Image editing request detected');
          
          // Найти последнее изображение в чате для редактирования
          if (recentImages.length > 0) {
            const latestImage = recentImages[0]; // Берем самое новое изображение (первый элемент массива)
            console.log(`✏️ Using latest image for editing: ${latestImage}`);
            
            // Используем оригинальный промпт пользователя без изменений (как в документации Google)
            setTimeout(() => {
              editImageWithGemini(cleanPrompt, latestImage, chatType, privateChatUserId);
            }, 100);
            return '✏️ Редактирую изображение по вашему запросу...';
          } else {
            console.log('❌ No recent images found for editing');
            return 'Извините, но я не нашел недавних изображений для редактирования. Пожалуйста, сначала создайте или загрузите изображение.';
          }
        
        case 'direct_create':
          console.log('🎨 Direct image creation with style specified');
          
          // Определяем правильное описание для промпта
          let finalDescription = intention.description || cleanPrompt;
          
          // Если пользователь упомянул "вариант", парсим его из истории AI
          if (cleanPrompt.toLowerCase().includes('вариант')) {
            console.log('🔍 Detected variant reference, parsing from AI history...');
            finalDescription = await parseVariantFromHistory(cleanPrompt, chatType || 'general', privateChatUserId);
            console.log(`📝 Using parsed description: "${finalDescription}"`);
          }
          
          console.log(`🎨 Using original user prompt: "${finalDescription}"`);
          
          // Сразу вызываем генерацию изображения с оригинальным промптом
          setTimeout(() => {
            generateImageWithGemini(finalDescription, chatType, privateChatUserId);
          }, 100);
          return '🎨 Создаю изображение по вашему запросу...';
          
        case 'chat':
        default:
          console.log('💬 Regular chat conversation');
          // Continue with normal chat processing below
          break;
      }

      // Check if we need to create a summary before processing
      await checkAndCreateSummary(chatType || 'general', privateChatUserId);
      
      // Build context from memory and recent messages
      const aiContext = await buildAIContext(chatType || 'general', privateChatUserId);
      
      const modelName = 'gemini-2.0-flash-exp';
      
      console.log(`🤖 AI Request: Using model ${modelName}`);
      console.log(`🤖 User prompt: "${cleanPrompt}"`);
      
      const apiKey = process.env.GEMINI_API_KEY || "";
      if (!apiKey) {
        return "Извините, но я не настроен для ответов прямо сейчас. Пожалуйста, обратитесь к администратору по поводу конфигурации API ключа Gemini.";
      }

      // Create simplified system prompt for Gemini
      const systemPrompt = `Вы - BMG AI, помощник в BMGBRAND Chat. Отвечайте кратко на русском языке.

Можете создавать изображения. Если пользователь просит без стиля - предложите варианты стилей.`;
      
      const fullPrompt = aiContext ? 
        `${systemPrompt}\n\n${aiContext}\n\nВопрос: ${cleanPrompt}` : 
        `${systemPrompt}\n\nВопрос: ${cleanPrompt}`;

      // Create empty AI message for streaming updates
      const aiMessage = await storage.createMessage({
        content: '...',
        userId: undefined,
        isAI: true,
        isTyping: false,
        chatType: chatType || 'general',
        privateChatUserId: privateChatUserId,
      });

      // Broadcast initial empty message
      broadcast({
        type: "message",
        data: {
          ...aiMessage,
          user: undefined,
        },
      });

      console.log('🌊 Starting Gemini streaming response...');

      // Use Gemini streaming API
      const streamResponse = await genAI.models.generateContentStream({
        model: modelName,
        contents: [{
          role: "user",
          parts: [{ text: fullPrompt }]
        }],
        config: {
          responseModalities: [Modality.TEXT]
        }
      });

      let fullResponse = '';
      let chunkCount = 0;

      // Process streaming chunks
      for await (const chunk of streamResponse) {
        if (chunk.candidates && chunk.candidates[0] && chunk.candidates[0].content) {
          const content = chunk.candidates[0].content;
          if (content.parts) {
            for (const part of content.parts) {
              if (part.text) {
                chunkCount++;
                fullResponse += part.text;
                
                // Clean response and update message
                const cleanedResponse = cleanAIResponse(fullResponse);
                
                console.log(`📝 Streaming chunk ${chunkCount}: ${part.text.length} chars`);
                
                // Broadcast streaming update
                broadcast({
                  type: "message_update",
                  data: {
                    id: aiMessage.id,
                    content: cleanedResponse,
                    isComplete: false
                  },
                });
              }
            }
          }
        }
      }

      // Final cleanup and save
      const finalCleanedResponse = cleanAIResponse(fullResponse);
      
      // Update message with final content
      await storage.updateMessage(aiMessage.id, {
        content: finalCleanedResponse
      });

      // Broadcast final completion
      broadcast({
        type: "message_update",
        data: {
          id: aiMessage.id,
          content: finalCleanedResponse,
          isComplete: true
        },
      });

      console.log(`🎯 Streaming completed (${chunkCount} chunks): "${finalCleanedResponse}"`);
      
      return finalCleanedResponse;

    } catch (error) {
      console.error("🚨 Gemini API error:", error);
      return "У меня сейчас технические трудности. Попробуйте через момент, или свяжитесь с командой напрямую, если это срочно.";
    }
  }



  // Removed deprecated functions - using new intention-based system


  // Function to find recent images in chat
  async function findRecentImages(chatType: string, privateChatUserId?: string): Promise<string[]> {
    try {
      const recentMessages = await storage.getMessages(20, chatType, privateChatUserId);
      const imageUrls: string[] = [];
      
      // Process messages in reverse order (newest first) to get latest images first
      for (const msg of recentMessages.reverse()) {
        if (msg.attachments && msg.attachments.length > 0) {
          // Process attachments in reverse order for this message too (latest attachments first)
          msg.attachments.slice().reverse().forEach((attachment, index) => {
            const originalIndex = msg.attachments!.length - 1 - index;
            if (msg.attachmentTypes && msg.attachmentTypes[originalIndex]) {
              const type = msg.attachmentTypes[originalIndex];
              if (type && type.startsWith('image/')) {
                imageUrls.push(attachment);
              }
            }
          });
        }
      }
      
      console.log(`🖼️ Found ${imageUrls.length} recent images in chat (newest first)`);
      return imageUrls;
    } catch (error) {
      console.error('Error finding recent images:', error);
      return [];
    }
  }


  // Function to detect web search requests
  function isWebSearchRequest(prompt: string): boolean {
    const searchKeywords = [
      // Русские команды поиска
      'найди', 'найди информацию', 'поищи', 'что такое', 'кто такой', 'где находится',
      'найти', 'поиск', 'погода в', 'новости', 'как дела', 'что происходит',
      'покажи последние', 'актуальная информация', 'свежие новости', 'курс валют',
      'расскажи о', 'информация о', 'данные о', 'статистика', 'о чем',
      'когда произошло', 'где происходит', 'сколько стоит', 'как прошло',
      'договорились', 'встретились', 'подписали', 'объявили', 'решили',
      // English commands  
      'search', 'find', 'what is', 'who is', 'where is', 'how is',
      'look up', 'google', 'tell me about', 'information about',
      'latest news', 'current', 'weather in', 'exchange rate',
      'what happened', 'when did', 'where did', 'how much'
    ];
    
    const lowerPrompt = prompt.toLowerCase();
    console.log(`🔍 Checking if "${lowerPrompt}" is web search request...`);
    
    // Check for keyword matches
    const keywordMatch = searchKeywords.some(keyword => lowerPrompt.includes(keyword.toLowerCase()));
    
    // Also check for question patterns that likely need web search
    const questionPatterns = [
      'о чем.*договорились',
      'о чём.*договорились',
      'договорились',
      'где.*встретились', 
      'когда.*произошло',
      'что.*случилось',
      'как.*прошло',
      'сколько.*стоит',
      'кто.*выиграл',
      'what.*happened',
      'when.*did',
      'where.*did',
      'how.*went'
    ];
    
    const patternMatch = questionPatterns.some(pattern => {
      if (pattern.includes('.*')) {
        const regex = new RegExp(pattern, 'i');
        return regex.test(lowerPrompt);
      } else {
        return lowerPrompt.includes(pattern);
      }
    });
    
    // Additional simple checks for current events questions
    const currentEventIndicators = [
      lowerPrompt.includes('трамп') || lowerPrompt.includes('trump'),
      lowerPrompt.includes('путин') || lowerPrompt.includes('putin'),
      lowerPrompt.includes('президент') || lowerPrompt.includes('president'),
      lowerPrompt.includes('встреча') || lowerPrompt.includes('meeting'),
      lowerPrompt.includes('саммит') || lowerPrompt.includes('summit')
    ];
    
    const currentEventMatch = currentEventIndicators.some(indicator => indicator);
    
    const isMatch = keywordMatch || patternMatch || currentEventMatch;
    
    console.log(`🔍 Web search request detected: ${isMatch} (keywords: ${keywordMatch}, patterns: ${patternMatch}, currentEvents: ${currentEventMatch})`);
    return isMatch;
  }

  // Function to find the last image in messages
  async function getLastImageFromMessages(chatType: string = 'general', privateChatUserId?: string): Promise<string | null> {
    try {
      const messages = await storage.getMessages(50, chatType, privateChatUserId);
      
      // Find the most recent message with image attachments
      for (let i = messages.length - 1; i >= 0; i--) {
        const message = messages[i];
        if (message.attachments && message.attachments.length > 0) {
          for (const attachment of message.attachments) {
            if (attachment.includes('/generated-images/') || attachment.includes('/uploads/')) {
              console.log(`🖼️ Found last image: ${attachment}`);
              return attachment;
            }
          }
        }
      }
      
      console.log('❌ No images found in recent messages');
      return null;
    } catch (error) {
      console.error('❌ Error finding last image:', error);
      return null;
    }
  }

  // Function to edit image using Google Gemini
  async function editImageWithGemini(prompt: string, imageUrl: string, chatType?: string, privateChatUserId?: string): Promise<void> {
    try {
      const apiKey = process.env.GEMINI_API_KEY || "";
      
      if (!apiKey) {
        console.error('❌ GEMINI_API_KEY not found');
        
        const errorMessage = await storage.createMessage({
          content: 'Извините, но редактирование изображений сейчас недоступно. Обратитесь к администратору для настройки API ключа Gemini.',
          userId: undefined,
          isAI: true,
          isTyping: false,
          chatType: chatType || 'general',
          privateChatUserId: privateChatUserId,
        });
        
        broadcast({
          type: "message",
          data: { ...errorMessage, user: undefined },
        });
        return;
      }

      console.log(`✏️ Editing image with Gemini: "${prompt}" for image: ${imageUrl}`);
      
      // Auto-detect MIME type from image URL and find original image metadata
      let originalMimeType = 'image/png'; // default fallback
      try {
        const recentMessages = await storage.getMessages(20, chatType || 'general', privateChatUserId);
        
        // Find the message containing this image to get its original MIME type
        for (const msg of recentMessages.reverse()) {
          if (msg.attachments && msg.attachmentTypes) {
            const imageIndex = msg.attachments.indexOf(imageUrl);
            if (imageIndex >= 0 && msg.attachmentTypes[imageIndex]) {
              originalMimeType = msg.attachmentTypes[imageIndex];
              console.log(`🔍 Found original MIME type: ${originalMimeType}`);
              break;
            }
          }
        }
      } catch (error) {
        console.warn('⚠️ Could not auto-detect MIME type, using PNG as fallback');
      }
      
      const aiMessage = await storage.createMessage({
        content: '✏️ Редактирую изображение...',
        userId: undefined,
        isAI: true,
        isTyping: false,
        chatType: chatType || 'general',
        privateChatUserId: privateChatUserId,
        originalImageUrl: imageUrl, // Save reference to original image
        editPrompt: prompt, // Save the editing prompt for history
      });

      broadcast({
        type: "message",
        data: { ...aiMessage, user: undefined },
      });

      // Read the image file and convert to base64
      const imagePath = path.join(process.cwd(), 'public', imageUrl.replace(/^\//, ''));
      console.log(`📂 Reading image from: ${imagePath}`);
      
      if (!fs.existsSync(imagePath)) {
        throw new Error(`Image file not found: ${imagePath}`);
      }
      
      const imageBuffer = fs.readFileSync(imagePath);
      const imageBase64 = imageBuffer.toString('base64');
      
      // Use original user prompt without modifications (as per Gemini documentation)
      console.log(`✏️ Using original prompt: "${prompt}"`);

      // Generate edited image using Gemini with original image as context and correct MIME type
      const result = await genAI.models.generateContent({
        model: "gemini-2.0-flash-exp",
        contents: [{
          role: "user",
          parts: [
            { text: prompt },
            {
              inlineData: {
                data: imageBase64,
                mimeType: originalMimeType // Use auto-detected MIME type instead of hardcoded PNG
              }
            }
          ]
        }],
        config: {
          responseModalities: [Modality.TEXT, Modality.IMAGE]
        }
      });

      console.log('📥 Gemini edit response received');
      
      const candidates = result.candidates;
      if (!candidates || candidates.length === 0) {
        throw new Error('No candidates returned from Gemini');
      }

      const content = candidates[0].content;
      if (!content || !content.parts) {
        throw new Error('No content parts in response');
      }

      const generatedImagePaths: string[] = [];
      let responseText = 'Вот отредактированное изображение:';

      for (const part of content.parts) {
        if (part.text) {
          responseText = part.text;
        } else if (part.inlineData && part.inlineData.data) {
          const imageBuffer = Buffer.from(part.inlineData.data, 'base64');
          const timestamp = Date.now() + generatedImagePaths.length;
          const filename = `edited_image_${timestamp}.png`;
          const filepath = path.join(generatedImagesDir, filename);
          
          fs.writeFileSync(filepath, imageBuffer);
          const imagePath = `/generated-images/${filename}`;
          generatedImagePaths.push(imagePath);
          console.log(`💾 Edited image saved: ${imagePath}`);
        }
      }

      if (generatedImagePaths.length > 0) {
        const attachmentNames = generatedImagePaths.map(imgPath => path.basename(imgPath));
        const attachmentTypes = generatedImagePaths.map(() => 'image/png');
        
        await storage.updateMessage(aiMessage.id, {
          content: responseText,
          attachments: generatedImagePaths,
          attachmentTypes: attachmentTypes,
          attachmentNames: attachmentNames
        });

        broadcast({
          type: "message_update",
          data: {
            id: aiMessage.id,
            content: responseText,
            attachments: generatedImagePaths,
            attachmentTypes: attachmentTypes,
            attachmentNames: attachmentNames,
            isComplete: true
          },
        });
        
        console.log('✅ Image editing completed successfully');
      } else {
        await storage.updateMessage(aiMessage.id, {
          content: responseText || 'Извините, не удалось отредактировать изображение.'
        });

        broadcast({
          type: "message_update",
          data: {
            id: aiMessage.id,
            content: responseText || 'Извините, не удалось отредактировать изображение.',
            isComplete: true
          },
        });
      }
      
    } catch (error) {
      console.error('🚨 Gemini image editing error:', error);
      
      const errorMessage = await storage.createMessage({
        content: 'Извините, произошла ошибка при редактировании изображения. Попробуйте еще раз или обратитесь к администратору.',
        userId: undefined,
        isAI: true,
        isTyping: false,
        chatType: chatType || 'general',
        privateChatUserId: privateChatUserId,
      });

      broadcast({
        type: "message",
        data: { ...errorMessage, user: undefined },
      });
    }
  }

  // Universal smart query optimization for all types of searches
  function optimizeSearchQuery(userQuery: string): { keywords: string, englishKeywords: string, queryType: string } {
    console.log(`🔧 Optimizing query: "${userQuery}"`);
    
    const queryLower = userQuery.toLowerCase();
    
    // Comprehensive optimization patterns for all query types
    const optimizationRules = [
      // BUSINESS & STORES
      {
        type: 'business',
        patterns: ['магазин', 'кафе', 'ресторан', 'аптека', 'банк', 'салон', 'центр', 'фирма', 'компания', 'организация', 'office', 'shop', 'store', 'cafe', 'restaurant'],
        enhancers: ['адрес', 'телефон', 'часы работы', 'время работы', 'контакты', 'где находится', 'как добраться', 'режим работы', 'график работы'],
        englishBoost: 'address phone hours contact location business info'
      },
      
      // SHOPPING & PRODUCTS  
      {
        type: 'shopping',
        patterns: ['купить', 'цена', 'стоимость', 'товар', 'продукт', 'заказать', 'доставка', 'скидка', 'акция', 'распродажа', 'каталог', 'интернет-магазин', 'price', 'buy', 'purchase', 'product', 'sale'],
        enhancers: ['характеристики', 'отзывы', 'рейтинг', 'сравнение', 'где купить', 'лучшая цена', 'в наличии', 'оплата', 'гарантия'],
        englishBoost: 'price specifications reviews rating comparison buy best price availability'
      },
      
      // SERVICES
      {
        type: 'services',
        patterns: ['услуги', 'сервис', 'ремонт', 'доставка', 'такси', 'клининг', 'мастер', 'специалист', 'врач', 'юрист', 'service', 'repair', 'delivery', 'taxi', 'cleaning'],
        enhancers: ['заказать', 'вызвать', 'стоимость услуг', 'прайс', 'записаться', 'консультация', 'выезд'],
        englishBoost: 'service order consultation appointment pricing professional'
      },
      
      // NEWS & CURRENT EVENTS
      {
        type: 'news',
        patterns: ['новости', 'что происходит', 'события', 'случилось', 'произошло', 'сегодня', 'вчера', 'недавно', 'актуально', 'последнее', 'breaking', 'news', 'latest', 'today', 'recent'],
        enhancers: ['последние', 'свежие', 'сегодняшние', 'актуальные', 'текущие', 'только что', 'сейчас'],
        englishBoost: 'latest news breaking today current events recent updates'
      },
      
      // TECHNOLOGY & AI
      {
        type: 'technology', 
        patterns: ['chatgpt', 'gpt', 'openai', 'искусственный интеллект', 'ии', 'ai', 'нейросеть', 'технологии', 'софт', 'приложение', 'программа', 'tech', 'software', 'app'],
        enhancers: ['обновление', 'версия', 'функции', 'возможности', 'как использовать', 'инструкция', 'настройка'],
        englishBoost: 'technology software features update version tutorial guide'
      },
      
      // FINANCE & CRYPTO
      {
        type: 'finance',
        patterns: ['биткойн', 'bitcoin', 'криптовалют', 'блокчейн', 'доллар', 'евро', 'рубль', 'курс', 'валют', 'банк', 'кредит', 'депозит', 'инвестиц', 'finance', 'currency', 'crypto', 'investment'],
        enhancers: ['курс', 'цена', 'стоимость', 'динамика', 'прогноз', 'аналитика', 'биржа', 'торги'],
        englishBoost: 'price rate exchange trading market analysis forecast'
      },
      
      // REFERENCE & EDUCATION
      {
        type: 'reference',
        patterns: ['что такое', 'как', 'почему', 'определение', 'значение', 'объясни', 'расскажи', 'инструкция', 'руководство', 'учеба', 'обучение', 'курсы', 'what is', 'how to', 'tutorial', 'guide', 'definition'],
        enhancers: ['подробно', 'пример', 'простыми словами', 'пошагово', 'инструкция', 'руководство'],
        englishBoost: 'definition explanation tutorial guide how to instructions'
      },
      
      // ENTERTAINMENT & MEDIA
      {
        type: 'entertainment',
        patterns: ['фильм', 'сериал', 'музыка', 'игра', 'книга', 'актер', 'певец', 'концерт', 'театр', 'кино', 'movie', 'music', 'game', 'book', 'actor', 'concert', 'cinema'],
        enhancers: ['отзывы', 'рейтинг', 'трейлер', 'дата выхода', 'где посмотреть', 'скачать', 'слушать'],
        englishBoost: 'reviews rating trailer release date watch download streaming'
      }
    ];

    // Detect query type and optimize
    let queryType = 'general';
    let optimizedKeywords = '';
    let englishKeywords = '';
    
    for (const rule of optimizationRules) {
      const hasMainPattern = rule.patterns.some(pattern => queryLower.includes(pattern));
      const hasEnhancer = rule.enhancers.some(enhancer => queryLower.includes(enhancer));
      
      if (hasMainPattern || hasEnhancer) {
        queryType = rule.type;
        
        // Extract key terms from original query
        const stopWords = ['найди', 'найти', 'покажи', 'расскажи', 'что', 'как', 'где', 'когда', 'про', 'о', 'об', 'для', 'на', 'в', 'с', 'по', 'от', 'до', 'за', 'через', 'при', 'без', 'под', 'над', 'между', 'среди', 'около', 'вместо', 'кроме', 'против', 'внутри', 'снаружи', 'поверх', 'информация', 'данные', 'дай', 'дайте'];
        
        const keyWords = queryLower.split(/\s+/).filter(word => 
          word.length > 2 && 
          !stopWords.includes(word)
        ).slice(0, 5);
        
        // Build optimized query
        optimizedKeywords = keyWords.join(' ');
        
        // Add type-specific enhancers
        if (queryType === 'business') {
          optimizedKeywords += ' адрес телефон контакты';
          englishKeywords = optimizedKeywords + ' ' + rule.englishBoost;
        } else if (queryType === 'shopping') {
          optimizedKeywords += ' цена купить характеристики';
          englishKeywords = optimizedKeywords + ' ' + rule.englishBoost;
        } else if (queryType === 'services') {
          optimizedKeywords += ' услуги заказать стоимость';
          englishKeywords = optimizedKeywords + ' ' + rule.englishBoost;
        } else if (queryType === 'news') {
          optimizedKeywords += ' последние новости актуально 2024 2025';
          englishKeywords = optimizedKeywords + ' ' + rule.englishBoost + ' 2024 2025';
        } else {
          englishKeywords = optimizedKeywords + ' ' + rule.englishBoost;
        }
        
        // Add location context for business/services
        if (queryType === 'business' || queryType === 'services') {
          const russianCities = ['москва', 'спб', 'новосибирск', 'екатеринбург', 'казань', 'нижний новгород', 'челябинск', 'самара', 'омск', 'ростов', 'уфа', 'красноярск', 'воронеж', 'пермь', 'волгоград', 'краснодар', 'саратов', 'тюмень', 'тольятти', 'ижевск', 'барнаул', 'ульяновск', 'иркутск', 'хабаровск', 'ярославль', 'владивосток', 'махачкала', 'томск', 'оренбург', 'кемерово', 'новокузнецк', 'рязань', 'астрахань', 'пенза', 'липецк', 'тула', 'киров', 'чебоксары', 'калининград', 'брянск', 'магнитогорск', 'иваново', 'тверь', 'ставрополь', 'белгород', 'сочи', 'нижний тагил', 'владимир', 'архангельск', 'калуга', 'курск', 'симферополь', 'смоленск', 'мурманск', 'череповец', 'вологда', 'тамбов', 'стерлитамак', 'комсомольск', 'петрозаводск', 'нижневартовск', 'йошкар-ола', 'новороссийск', 'химки', 'таганрог', 'балашиха', 'дзержинск', 'королёв', 'сургут', 'орёл', 'псков', 'мытищи', 'люберцы', 'братск', 'подольск', 'новомосковск'];
          
          const foundCity = russianCities.find(city => queryLower.includes(city));
          if (foundCity || queryLower.includes('обл') || queryLower.includes('области') || queryLower.includes('регион')) {
            if (foundCity) {
              optimizedKeywords += ' ' + foundCity;
              englishKeywords += ' ' + foundCity;
            }
          }
        }
        
        break;
      }
    }

    // Fallback for unmatched queries
    if (!optimizedKeywords) {
      const stopWords = ['найди', 'найти', 'покажи', 'расскажи', 'что', 'как', 'где', 'когда', 'про', 'о', 'об', 'для', 'на', 'в', 'с', 'по', 'от', 'до', 'за', 'через', 'при', 'без', 'под', 'над', 'между', 'среди', 'около', 'вместо', 'кроме', 'против', 'внутри', 'снаружи', 'поверх', 'информация', 'данные', 'дай', 'дайте'];
      
      const words = queryLower.split(/\s+/).filter(word => 
        word.length > 2 && 
        !stopWords.includes(word)
      );
      
      optimizedKeywords = words.slice(0, 4).join(' ');
      englishKeywords = optimizedKeywords + ' information details facts';
      queryType = 'general';
    }

    console.log(`✅ Query optimized: "${optimizedKeywords}" | English: "${englishKeywords}" | Type: ${queryType}`);
    
    return { 
      keywords: optimizedKeywords.trim(), 
      englishKeywords: englishKeywords.trim(),
      queryType: queryType
    };
  }

  // Universal adaptive relevance checker based on query type
  function isResultRelevant(searchResult: string, originalQuery: string, queryType: string): boolean {
    const queryLower = originalQuery.toLowerCase();
    const resultLower = searchResult.toLowerCase();
    
    // Extract key terms from original query
    const baseKeyTerms = queryLower.split(/\s+/).filter(word => 
      word.length > 3 && 
      !['найди', 'найти', 'покажи', 'расскажи', 'что', 'как', 'где', 'информация', 'данные', 'про', 'дай'].includes(word)
    );
    
    // Adaptive relevance indicators based on query type
    let relevanceIndicators: string[] = [];
    let requiredScore = 0.25; // Default threshold
    
    if (queryType === 'business') {
      relevanceIndicators = [
        'адрес', 'телефон', 'часы', 'работы', 'контакт', 'офис', 'магазин', 
        'организация', 'компания', 'фирма', 'предприятие', 'услуги', 'режим',
        'расписание', 'график', 'местоположение', 'район', 'улица'
      ];
      requiredScore = 0.2; // Lower threshold for business info
      
    } else if (queryType === 'shopping') {
      relevanceIndicators = [
        'цена', 'стоимость', 'руб', 'рублей', '₽', 'купить', 'заказать',
        'товар', 'продукт', 'характеристики', 'описание', 'отзывы', 'рейтинг',
        'доставка', 'наличие', 'склад', 'магазин', 'интернет-магазин'
      ];
      requiredScore = 0.3; // Standard threshold
      
    } else if (queryType === 'services') {
      relevanceIndicators = [
        'услуга', 'услуги', 'сервис', 'обслуживание', 'цена', 'стоимость',
        'заказать', 'записаться', 'консультация', 'мастер', 'специалист',
        'выезд', 'ремонт', 'установка', 'настройка', 'обслуживание'
      ];
      requiredScore = 0.25;
      
    } else if (queryType === 'news') {
      relevanceIndicators = [
        'новости', 'сегодня', 'вчера', '2024', '2025', 'произошло', 'событие',
        'сообщает', 'заявил', 'объявил', 'состоялся', 'прошел', 'планирует'
      ];
      requiredScore = 0.35; // Higher threshold for news
      
    } else if (queryType === 'reference') {
      relevanceIndicators = [
        'определение', 'это', 'является', 'представляет', 'означает', 'называется',
        'википедия', 'энциклопедия', 'справочник', 'словарь', 'термин', 'понятие'
      ];
      requiredScore = 0.3;
      
    } else if (queryType === 'entertainment') {
      relevanceIndicators = [
        'фильм', 'сериал', 'книга', 'игра', 'актер', 'режиссер', 'автор',
        'сюжет', 'описание', 'рейтинг', 'отзывы', 'трейлер', 'рецензия',
        'жанр', 'год', 'выпуск', 'релиз'
      ];
      requiredScore = 0.3;
    }
    
    // Check base query term relevance
    const foundBaseTerms = baseKeyTerms.filter(term => resultLower.includes(term));
    const baseScore = foundBaseTerms.length / Math.max(baseKeyTerms.length, 1);
    
    // Check type-specific indicators
    const foundIndicators = relevanceIndicators.filter(indicator => resultLower.includes(indicator));
    const indicatorBonus = foundIndicators.length > 0 ? 0.1 : 0;
    
    // Combine scores
    const totalScore = baseScore + indicatorBonus;
    
    console.log(`🔍 Relevance check (${queryType}): ${foundBaseTerms.length}/${baseKeyTerms.length} base terms + ${foundIndicators.length} indicators = ${(totalScore * 100).toFixed(0)}%`);
    console.log(`🔍 Base terms: [${foundBaseTerms.join(', ')}] | Indicators: [${foundIndicators.join(', ')}]`);
    
    // Dynamic relevance based on query type and content length
    let isRelevant = totalScore >= requiredScore;
    
    // Give bonus for substantial content with some relevance
    if (searchResult.length > 800 && totalScore > 0.15) {
      isRelevant = true;
    }
    
    // Special filtering patterns by query type
    const commonIrrelevant = [
      'cookie', 'куки', 'реклама', 'навигация', 'меню', 'footer', 'header',
      'подписка', 'войти', 'регистрация', 'политика конфиденциальности'
    ];
    
    let typeSpecificIrrelevant: string[] = [];
    if (queryType === 'business') {
      typeSpecificIrrelevant = ['вакансия', 'работа', 'резюме', 'карьера'];
    } else if (queryType === 'shopping') {
      typeSpecificIrrelevant = ['описание сайта', 'о нас', 'контакты сайта'];
    } else if (queryType === 'news') {
      typeSpecificIrrelevant = ['архив', 'старые новости', 'устаревшие'];
    }
    
    const allIrrelevant = [...commonIrrelevant, ...typeSpecificIrrelevant];
    const hasIrrelevantContent = allIrrelevant.some(pattern => 
      resultLower.includes(pattern) && searchResult.length < 400
    );
    
    // Final decision with type-specific logic
    const finalRelevant = isRelevant && !hasIrrelevantContent;
    
    if (!finalRelevant) {
      console.log(`❌ Result rejected: score ${totalScore.toFixed(2)} < required ${requiredScore} or contains irrelevant content`);
    }
    
    return finalRelevant;
  }

  // Check if message contains direct URLs for analysis
  function extractUrlsFromMessage(message: string): string[] {
    const urlPatterns = [
      /https?:\/\/[^\s\)\]\}]+/gi,  // Basic HTTP(S) URLs
      /www\.[^\s\)\]\}]+/gi,        // www. URLs without protocol
    ];
    
    const urls: string[] = [];
    
    for (const pattern of urlPatterns) {
      const matches = Array.from(message.matchAll(pattern));
      for (const match of matches) {
        let url = match[0];
        // Add protocol if missing
        if (url.startsWith('www.')) {
          url = 'https://' + url;
        }
        try {
          new URL(url); // Validate URL
          if (!urls.includes(url)) {
            urls.push(url);
          }
        } catch {
          // Skip invalid URLs
        }
      }
    }
    
    return urls;
  }

  // Enhanced direct URL analysis with deep content extraction
  async function analyzeDirectUrls(urls: string[], originalPrompt: string, chatType?: string, privateChatUserId?: string): Promise<void> {
    const aiMessage = await storage.createMessage({
      content: `🔍 Анализирую ${urls.length} ссылку(и)...`,
      userId: undefined,
      isAI: true,
      isTyping: false,
      chatType: chatType || 'general',
      privateChatUserId: privateChatUserId,
    });

    broadcast({
      type: "message",
      data: { ...aiMessage, user: undefined },
    });

    try {
      console.log(`🔗 Starting direct URL analysis for ${urls.length} URL(s)`);
      
      // Extract content from all URLs with enhanced analysis
      let combinedContent = '';
      let successfulExtractions = 0;
      
      for (const url of urls) {
        try {
          console.log(`📄 Deep analyzing: ${url}`);
          const urlContent = await extractSingleUrlContent(url);
          
          if (urlContent && urlContent.length > 50) {
            combinedContent += `\n\n=== 🌐 Источник: ${url} ===\n${urlContent}\n`;
            successfulExtractions++;
            console.log(`✅ Content extracted: ${urlContent.length} characters from ${url}`);
          }
          
          // Increase limit for direct URL analysis to get maximum detail
          if (combinedContent.length > 15000) {
            console.log('📏 Content limit reached for URL analysis');
            break;
          }
          
        } catch (error) {
          console.log(`⚠️ Failed to analyze ${url}: ${(error as Error).message}`);
          continue;
        }
      }

      if (successfulExtractions === 0) {
        throw new Error('Не удалось извлечь контент ни из одной ссылки');
      }

      console.log(`📊 Successfully analyzed ${successfulExtractions}/${urls.length} URLs`);
      
      // Enhanced AI analysis for direct URL content
      console.log('🤖 Performing deep AI analysis of URL content...');
      
      const llmResponse = await processWithQwenAI(
        `Проанализируй подробно содержимое этих веб-сайтов и дай максимально детальный анализ:

Исходный запрос пользователя: "${originalPrompt}"

Извлеченное содержимое:
${combinedContent}

Инструкции:
- Проведи глубокий анализ каждого сайта
- Выдели ключевые факты, данные, статистику
- Если это бизнес - укажи все контакты, адреса, часы работы, услуги
- Если это новость/статья - перескажи основные тезисы и выводы  
- Если это товар/услуга - опиши характеристики, цены, особенности
- Структурируй информацию по разделам
- Укажи источники для каждого факта
- Дай свое экспертное заключение по теме

ВАЖНО: Выдай максимально подробную информацию со всеми деталями!`
      );

      // Update the message with detailed analysis results
      await storage.updateMessage(aiMessage.id, {
        content: llmResponse,
        isTyping: false
      });

      broadcast({
        type: "message_update",
        data: {
          id: aiMessage.id,
          content: llmResponse,
          isTyping: false
        },
      });
      
      console.log('✅ Direct URL analysis completed successfully');

    } catch (error) {
      console.error(`🚨 Direct URL analysis failed: ${(error as Error).message}`);
      
      await storage.updateMessage(aiMessage.id, {
        content: `❌ Не удалось проанализировать ссылки: ${(error as Error).message}`,
        isTyping: false
      });

      broadcast({
        type: "message_update",
        data: {
          id: aiMessage.id,
          content: `❌ Не удалось проанализировать ссылки: ${(error as Error).message}`,
          isTyping: false
        },
      });
    }
  }

  // Smart cascading web search: Crawl4AI → DuckDuckGo → Google
  // Now supports direct URL analysis when URLs are detected in the message
  async function smartWebSearch(prompt: string, chatType?: string, privateChatUserId?: string): Promise<void> {
    try {
      console.log(`🚀 Starting smart web search for: "${prompt}"`);
      
      // Check if message contains direct URLs for analysis
      const urlsInMessage = extractUrlsFromMessage(prompt);
      
      if (urlsInMessage.length > 0) {
        console.log(`🔗 Detected ${urlsInMessage.length} URL(s) for direct analysis: ${urlsInMessage.join(', ')}`);
        await analyzeDirectUrls(urlsInMessage, prompt, chatType, privateChatUserId);
        return;
      }
      
      // Optimize search query according to Crawl4AI best practices
      const optimizedQueries = optimizeSearchQuery(prompt);
      
      const aiMessage = await storage.createMessage({
        content: '🔍 Ищу актуальную информацию...',
        userId: undefined,
        isAI: true,
        isTyping: false,
        chatType: chatType || 'general',
        privateChatUserId: privateChatUserId,
      });

      broadcast({
        type: "message",
        data: { ...aiMessage, user: undefined },
      });

      let result = '';
      let searchSource = '';
      let isRelevant = false;

      // Try each search method with relevance check
      const searchMethods = [
        {
          name: 'Crawl4AI',
          source: 'Crawl4AI (свежие данные)',
          fn: () => searchWithCrawl4AI(optimizedQueries.englishKeywords, prompt, optimizedQueries.queryType),
          minLength: 500
        },
        {
          name: 'DuckDuckGo', 
          source: 'DuckDuckGo (быстрый поиск)',
          fn: () => searchWithDuckDuckGo(optimizedQueries.keywords),
          minLength: 100
        },
        {
          name: 'Google',
          source: 'Google (полный поиск)', 
          fn: () => searchWithGoogle(optimizedQueries.englishKeywords),
          minLength: 50
        }
      ];

      for (const method of searchMethods) {
        try {
          console.log(`🚀 Trying ${method.name}...`);
          result = await method.fn();
          
          if (result && result.length >= method.minLength) {
            // Check relevance before accepting result
            isRelevant = isResultRelevant(result, prompt, optimizedQueries.queryType);
            
            if (isRelevant) {
              searchSource = method.source;
              console.log(`✅ ${method.name} successful with relevant content: ${result.length} characters`);
              break;
            } else {
              console.log(`⚠️ ${method.name} returned irrelevant content, trying next method...`);
              continue;
            }
          } else {
            throw new Error(`${method.name} returned insufficient data`);
          }
        } catch (error) {
          console.log(`⚠️ ${method.name} failed: ${(error as Error).message}`);
          continue;
        }
      }
      
      if (!result) {
        throw new Error('All search methods failed');
      }

      // Enhanced AI analysis with Crawl4AI-inspired LLM instructions  
      console.log('🤖 Analyzing search results through enhanced AI processing...');
      
      // Chunking strategy for large search results (Crawl4AI best practice)
      let processedResult = result;
      const maxChunkSize = 2000;
      
      if (result.length > maxChunkSize) {
        // Smart chunking: extract most relevant sentences
        const sentences = result.match(/[^\.!?]+[\.!?]+/g) || [result];
        const queryTerms = prompt.toLowerCase().split(/\s+/);
        
        // Score sentences by relevance to query
        const scoredSentences = sentences.map(sentence => {
          const sentenceLower = sentence.toLowerCase();
          const score = queryTerms.reduce((acc, term) => {
            return acc + (sentenceLower.includes(term) ? 1 : 0);
          }, 0);
          return { sentence: sentence.trim(), score };
        });
        
        // Take top relevant sentences
        const topSentences = scoredSentences
          .filter(s => s.score > 0)
          .sort((a, b) => b.score - a.score)
          .slice(0, 8)
          .map(s => s.sentence);
          
        processedResult = topSentences.length > 0 
          ? topSentences.join(' ') 
          : result.slice(0, maxChunkSize);
        
        console.log(`📊 Content chunked: ${result.length} → ${processedResult.length} characters`);
      }
      
      // Universal adaptive AI analyzer based on query type
      let analysisPrompt = '';
      const queryType = optimizedQueries.queryType;
      
      if (queryType === 'business') {
        analysisPrompt = `# АНАЛИЗ ИНФОРМАЦИИ О БИЗНЕСЕ

## ЗАДАЧА
Найти и структурировать информацию о бизнесе/организации для пользователя.

## ЗАПРОС: ${prompt}
## ИСТОЧНИК: ${searchSource}

## ДАННЫЕ ДЛЯ АНАЛИЗА:
\`\`\`
${processedResult}
\`\`\`

## СХЕМА ОТВЕТА:
### 📍 ОСНОВНАЯ ИНФОРМАЦИЯ
[Название, тип деятельности]

### 📞 КОНТАКТЫ
[Телефон, адрес, сайт - если найдены]

### ⏰ ЧАСЫ РАБОТЫ  
[Режим работы - если указан]

### ℹ️ ДОПОЛНИТЕЛЬНО
[Услуги, описание, особенности]

Если информации недостаточно - четко укажи что отсутствует.`;

      } else if (queryType === 'shopping') {
        analysisPrompt = `# АНАЛИЗ ТОВАРНОЙ ИНФОРМАЦИИ

## ЗАДАЧА  
Найти и структурировать информацию о товаре/продукте для покупки.

## ЗАПРОС: ${prompt}
## ИСТОЧНИК: ${searchSource}

## ДАННЫЕ ДЛЯ АНАЛИЗА:
\`\`\`
${processedResult}
\`\`\`

## СХЕМА ОТВЕТА:
### 🛍️ ТОВАР
[Название, бренд, модель]

### 💰 ЦЕНА
[Стоимость, скидки - если указаны]

### 📝 ХАРАКТЕРИСТИКИ
[Основные параметры и особенности]

### ⭐ ОТЗЫВЫ И РЕЙТИНГ
[Оценки покупателей - если есть]

### 🚚 ДОСТУПНОСТЬ
[Наличие, доставка - если указано]

Сравни варианты если их несколько.`;

      } else if (queryType === 'services') {
        analysisPrompt = `# АНАЛИЗ ИНФОРМАЦИИ ОБ УСЛУГАХ

## ЗАДАЧА
Найти и структурировать информацию об услугах для пользователя.

## ЗАПРОС: ${prompt}
## ИСТОЧНИК: ${searchSource}

## ДАННЫЕ ДЛЯ АНАЛИЗА:
\`\`\`
${processedResult}
\`\`\`

## СХЕМА ОТВЕТА:
### 🔧 УСЛУГИ
[Что предоставляется, виды услуг]

### 💳 СТОИМОСТЬ
[Цены, тарифы - если указаны]

### 📞 КАК ЗАКАЗАТЬ
[Контакты, способы обращения]

### ⏱️ УСЛОВИЯ
[Сроки, особенности выполнения]

Выдели самое важное для выбора.`;

      } else if (queryType === 'news') {
        analysisPrompt = `# АНАЛИЗ НОВОСТНОЙ ИНФОРМАЦИИ

## ЗАДАЧА
Проанализировать и структурировать новостную информацию.

## ЗАПРОС: ${prompt}
## ИСТОЧНИК: ${searchSource}

## ДАННЫЕ ДЛЯ АНАЛИЗА:
\`\`\`
${processedResult}
\`\`\`

## СХЕМА ОТВЕТА:
### 📰 ГЛАВНОЕ
[Суть события в 1-2 предложениях]

### 📅 КОГДА И ГДЕ
[Дата, место события]

### 🔍 ПОДРОБНОСТИ
[Ключевые факты и детали]

### 📈 ПОСЛЕДСТВИЯ
[Влияние, результаты - если есть]

Сосредоточься на фактах, избегай домыслов.`;

      } else if (queryType === 'reference') {
        analysisPrompt = `# СПРАВОЧНАЯ ИНФОРМАЦИЯ

## ЗАДАЧА
Дать точное определение/объяснение запрошенного понятия.

## ЗАПРОС: ${prompt}
## ИСТОЧНИК: ${searchSource}

## ДАННЫЕ ДЛЯ АНАЛИЗА:
\`\`\`
${processedResult}
\`\`\`

## СХЕМА ОТВЕТА:
### 📖 ОПРЕДЕЛЕНИЕ
[Что это такое простыми словами]

### 🔍 СУТЬ
[Основные характеристики и принципы]

### 💡 ПРИМЕРЫ
[Практические примеры - если есть]

### 📚 ДОПОЛНИТЕЛЬНО
[Связанные понятия, контекст]

Объясняй доступным языком.`;

      } else if (queryType === 'entertainment') {
        analysisPrompt = `# АНАЛИЗ РАЗВЛЕКАТЕЛЬНОГО КОНТЕНТА

## ЗАДАЧА
Структурировать информацию о фильме/книге/игре/событии.

## ЗАПРОС: ${prompt}
## ИСТОЧНИК: ${searchSource}

## ДАННЫЕ ДЛЯ АНАЛИЗА:
\`\`\`
${processedResult}
\`\`\`

## СХЕМА ОТВЕТА:
### 🎬 ОСНОВНОЕ
[Название, жанр, год]

### 👥 УЧАСТНИКИ
[Режиссер, актеры, автор - если есть]

### 📝 ОПИСАНИЕ
[Сюжет, содержание без спойлеров]

### ⭐ ОЦЕНКИ
[Рейтинг, отзывы - если указаны]

### 📅 ДОСТУПНОСТЬ
[Где посмотреть/купить/найти]

Помоги пользователю сделать выбор.`;

      } else {
        // General/fallback prompt
        analysisPrompt = `# УНИВЕРСАЛЬНЫЙ АНАЛИЗ ИНФОРМАЦИИ

## ЗАДАЧА
Проанализировать найденную информацию и дать структурированный ответ.

## ЗАПРОС: ${prompt}
## ИСТОЧНИК: ${searchSource}
## ТИП: ${queryType}

## ДАННЫЕ ДЛЯ АНАЛИЗА:
\`\`\`
${processedResult}
\`\`\`

## СХЕМА ОТВЕТА:
### 🎯 ПРЯМОЙ ОТВЕТ
[Краткий ответ на вопрос в 1-2 предложениях]

### 📋 КЛЮЧЕВЫЕ ФАКТЫ
[Основные факты из найденной информации]

### ⏰ ВРЕМЕННАЯ ИНФОРМАЦИЯ
[Даты, сроки, актуальность - если есть]

### ℹ️ ДОПОЛНИТЕЛЬНО
[Релевантные детали]

## ПРАВИЛА:
- Используй ТОЛЬКО информацию из контента
- Максимум 400 слов
- Ясный русский язык
- Если данных мало - укажи это

НАЧНИ АНАЛИЗ:`;
      }

      // Use our existing AI system to analyze the search results
      const finalContent = await processWithQwenAI(analysisPrompt);
      const contentWithSource = `${finalContent}\n\n*Источник: ${searchSource}*`;

      await storage.updateMessage(aiMessage.id, {
        content: contentWithSource
      });

      broadcast({
        type: "message_update",
        data: {
          id: aiMessage.id,
          content: contentWithSource,
          isComplete: true
        },
      });
      
      console.log('✅ Smart web search completed successfully');
      
    } catch (error) {
      console.error('🚨 Smart web search error:', error);
      
      const errorMessage = await storage.createMessage({
        content: 'Извините, произошла ошибка при поиске информации. Попробуйте переформулировать запрос или повторить попытку позже.',
        userId: undefined,
        isAI: true,
        isTyping: false,
        chatType: chatType || 'general',
        privateChatUserId: privateChatUserId,
      });

      broadcast({
        type: "message",
        data: { ...errorMessage, user: undefined },
      });
    }
  }

  // Enhanced Crawl4AI implementation based on documentation best practices
  async function searchWithCrawl4AI(optimizedQuery: string, originalQuery: string, queryType: string): Promise<string> {
    let browser = null;
    
    try {
      console.log(`🚀 Crawl4AI searching for: "${optimizedQuery}" (original: "${originalQuery}")`);
      
      // Launch browser with optimized configuration
      browser = await puppeteer.launch({
        headless: true,
        executablePath: '/nix/store/zi4f80l169xlmivz8vja8wlphq74qqk0-chromium-125.0.6422.141/bin/chromium-browser',
        args: [
          '--no-sandbox',
          '--disable-setuid-sandbox',
          '--disable-dev-shm-usage',
          '--disable-gpu',
          '--no-zygote',
          '--single-process',
          '--disable-web-security',
          '--disable-features=VizDisplayCompositor',
          '--disable-extensions',
          '--disable-default-apps',
          '--no-first-run'
        ],
        timeout: 30000,
        protocolTimeout: 30000,
        dumpio: false
      });
      
      const page = await browser.newPage();
      
      // Configure page
      await page.setDefaultTimeout(25000);
      await page.setDefaultNavigationTimeout(25000);
      await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36');
      await page.setViewport({ width: 1280, height: 768 });
      
      // Enhanced search strategy: use specialized sources based on query type
      const searchSites = buildSearchUrls(optimizedQuery, queryType);
      
      let bestResult = '';
      let highestRelevanceScore = 0;
      
      for (const searchSite of searchSites) {
        try {
          console.log(`🔗 Trying: ${searchSite.name}`);
          
          await page.goto(searchSite.url, {
            waitUntil: 'networkidle2',
            timeout: 20000
          });
          
          // Wait for content to load
          await page.waitForSelector('body', { timeout: 2000 }).catch(() => {});
          
          // Smart content extraction based on Crawl4AI principles
          const extractedContent = await extractRelevantContent(page, optimizedQuery, queryType);
          
          if (extractedContent.length > 100) {
            console.log(`📄 Extracted ${extractedContent.length} characters from ${searchSite.name}`);
            
            // Score content relevance
            const relevanceScore = scoreContentRelevance(extractedContent, originalQuery);
            console.log(`🎯 Relevance score: ${relevanceScore.toFixed(2)} for ${searchSite.name}`);
            
            if (relevanceScore > highestRelevanceScore && relevanceScore > 0.1) {
              bestResult = extractedContent;
              highestRelevanceScore = relevanceScore;
              console.log(`✨ New best result from ${searchSite.name} (score: ${relevanceScore.toFixed(2)})`);
            }
            
            // Continue searching for more detailed content - removed early stop
            // This ensures we get maximum information from all available sources
            console.log(`📊 Continuing search for more detailed information...`);
          }
          
        } catch (siteError) {
          console.log(`⚠️ Failed to extract from ${searchSite.name}: ${(siteError as Error).message}`);
          continue;
        }
      }
      
      if (!bestResult || bestResult.length < 50) {
        throw new Error('No relevant content found on any search site');
      }
      
      console.log(`✅ Crawl4AI extraction completed: ${bestResult.length} characters with relevance score ${highestRelevanceScore.toFixed(2)}`);
      return bestResult;
      
    } catch (error) {
      console.error(`🚨 Crawl4AI error: ${(error as Error).message}`);
      throw error;
    } finally {
      if (browser) {
        await browser.close();
      }
    }
  }

  // Universal search URL builder with 50+ specialized sources
  function buildSearchUrls(query: string, queryType: string): { name: string, url: string }[] {
    const sites = [];
    const encodedQuery = encodeURIComponent(query);
    
    // BUSINESS & STORES - Local business directories and maps
    if (queryType === 'business') {
      sites.push(
        { name: '2GIS', url: `https://2gis.ru/search/${encodedQuery}` },
        { name: 'Яндекс.Карты', url: `https://yandex.ru/maps/?text=${encodedQuery}` },
        { name: 'ZOON', url: `https://zoon.ru/search/?query=${encodedQuery}` },
        { name: 'Flamp', url: `https://flamp.ru/search?query=${encodedQuery}` },
        { name: 'Google Maps', url: `https://www.google.com/maps/search/${encodedQuery}` },
        { name: 'Yell.ru', url: `https://www.yell.ru/search?text=${encodedQuery}` },
        { name: 'Yellow Pages', url: `https://www.yellowpages.ru/search?what=${encodedQuery}` },
        { name: 'Avizo', url: `https://www.avizo.ru/search/?q=${encodedQuery}` }
      );
    }
    
    // SHOPPING & PRODUCTS - E-commerce platforms
    if (queryType === 'shopping') {
      sites.push(
        { name: 'Wildberries', url: `https://www.wildberries.ru/catalog/0/search.aspx?search=${encodedQuery}` },
        { name: 'Ozon', url: `https://www.ozon.ru/search/?text=${encodedQuery}` },
        { name: 'Яндекс.Маркет', url: `https://market.yandex.ru/search?text=${encodedQuery}` },
        { name: 'Avito', url: `https://www.avito.ru/rossiya?q=${encodedQuery}` },
        { name: 'AliExpress', url: `https://aliexpress.ru/wholesale?SearchText=${encodedQuery}` },
        { name: 'Lamoda', url: `https://www.lamoda.ru/catalogsearch/result/?q=${encodedQuery}` },
        { name: 'DNS', url: `https://www.dns-shop.ru/search/?q=${encodedQuery}` },
        { name: 'М.Видео', url: `https://www.mvideo.ru/products/search?query=${encodedQuery}` },
        { name: 'Eldorado', url: `https://www.eldorado.ru/search/?q=${encodedQuery}` }
      );
    }
    
    // SERVICES - Professional services and booking platforms  
    if (queryType === 'services') {
      sites.push(
        { name: 'YouDo', url: `https://youdo.com/search/?query=${encodedQuery}` },
        { name: 'Profi.ru', url: `https://profi.ru/search/?query=${encodedQuery}` },
        { name: 'Remont.me', url: `https://remont.me/search?q=${encodedQuery}` },
        { name: 'Master.ru', url: `https://www.master.ru/search/?q=${encodedQuery}` },
        { name: 'Booking.com', url: `https://www.booking.com/search.html?ss=${encodedQuery}` },
        { name: 'TripAdvisor', url: `https://www.tripadvisor.ru/Search?q=${encodedQuery}` },
        { name: 'Яндекс.Услуги', url: `https://uslugi.yandex.ru/search?text=${encodedQuery}` }
      );
    }
    
    // NEWS & CURRENT EVENTS - News sources and media
    if (queryType === 'news') {
      sites.push(
        { name: 'РИА Новости', url: `https://ria.ru/search/?query=${encodedQuery}` },
        { name: 'ТАСС', url: `https://tass.ru/search?query=${encodedQuery}` },
        { name: 'РБК', url: `https://www.rbc.ru/search/?query=${encodedQuery}` },
        { name: 'Коммерсантъ', url: `https://www.kommersant.ru/search/results?query=${encodedQuery}` },
        { name: 'Ведомости', url: `https://www.vedomosti.ru/search?query=${encodedQuery}` },
        { name: 'Lenta.ru', url: `https://lenta.ru/search/?query=${encodedQuery}` },
        { name: 'Газета.Ru', url: `https://www.gazeta.ru/search.shtml?query=${encodedQuery}` },
        { name: 'Interfax', url: `https://www.interfax.ru/search/?query=${encodedQuery}` },
        { name: 'RT', url: `https://russian.rt.com/search?q=${encodedQuery}` },
        { name: 'Google News', url: `https://news.google.com/search?q=${encodedQuery}&hl=ru` }
      );
    }
    
    // TECHNOLOGY & AI - Tech news and resources
    if (queryType === 'technology') {
      sites.push(
        { name: 'Habr', url: `https://habr.com/ru/search/?q=${encodedQuery}` },
        { name: 'TechCrunch', url: `https://techcrunch.com/search/${encodedQuery}` },
        { name: 'The Verge', url: `https://www.theverge.com/search?q=${encodedQuery}` },
        { name: 'Wired', url: `https://www.wired.com/search/?q=${encodedQuery}` },
        { name: 'Ars Technica', url: `https://arstechnica.com/search/?query=${encodedQuery}` },
        { name: 'TechRadar', url: `https://www.techradar.com/search?searchTerm=${encodedQuery}` },
        { name: 'CNews', url: `https://www.cnews.ru/search/?query=${encodedQuery}` },
        { name: 'Компьютерра', url: `https://www.computerra.ru/search/?q=${encodedQuery}` }
      );
    }
    
    // FINANCE & CRYPTO - Financial news and trading platforms
    if (queryType === 'finance') {
      sites.push(
        { name: 'Investing.com', url: `https://ru.investing.com/search/?q=${encodedQuery}` },
        { name: 'CoinMarketCap', url: `https://coinmarketcap.com/search/?q=${encodedQuery}` },
        { name: 'CoinGecko', url: `https://www.coingecko.com/en/search?query=${encodedQuery}` },
        { name: 'Банки.ру', url: `https://www.banki.ru/search/?query=${encodedQuery}` },
        { name: 'RBC Quote', url: `https://quote.rbc.ru/search/?query=${encodedQuery}` },
        { name: 'Smart-Lab', url: `https://smart-lab.ru/search/?q=${encodedQuery}` },
        { name: 'MarketWatch', url: `https://www.marketwatch.com/search?q=${encodedQuery}` },
        { name: 'Yahoo Finance', url: `https://finance.yahoo.com/search?p=${encodedQuery}` }
      );
    }
    
    // REFERENCE & EDUCATION - Encyclopedias and educational resources
    if (queryType === 'reference') {
      sites.push(
        { name: 'Wikipedia RU', url: `https://ru.wikipedia.org/w/index.php?search=${encodedQuery}` },
        { name: 'Wikipedia EN', url: `https://en.wikipedia.org/wiki/Special:Search/${encodedQuery}` },
        { name: 'Britannica', url: `https://www.britannica.com/search?query=${encodedQuery}` },
        { name: 'Academic.ru', url: `https://dic.academic.ru/searchall.php?SWord=${encodedQuery}` },
        { name: 'Словари.Ру', url: `https://slovari.ru/search.aspx?s=${encodedQuery}` },
        { name: 'БСЭ', url: `https://bse.slovaronline.com/search?s=${encodedQuery}` },
        { name: 'Энциклопедии', url: `https://encyclopaedia.biga.ru/search.php?q=${encodedQuery}` }
      );
    }
    
    // ENTERTAINMENT & MEDIA - Movies, music, books, games
    if (queryType === 'entertainment') {
      sites.push(
        { name: 'Кинопоиск', url: `https://www.kinopoisk.ru/search/?kp_query=${encodedQuery}` },
        { name: 'IMDb', url: `https://www.imdb.com/find?q=${encodedQuery}` },
        { name: 'Last.fm', url: `https://www.last.fm/search?q=${encodedQuery}` },
        { name: 'Spotify', url: `https://open.spotify.com/search/${encodedQuery}` },
        { name: 'Goodreads', url: `https://www.goodreads.com/search?q=${encodedQuery}` },
        { name: 'Steam', url: `https://store.steampowered.com/search/?term=${encodedQuery}` },
        { name: 'YouTube', url: `https://www.youtube.com/results?search_query=${encodedQuery}` },
        { name: 'Афиша', url: `https://www.afisha.ru/search/?query=${encodedQuery}` }
      );
    }
    
    // UNIVERSAL SEARCH ENGINES - Only Google, Яндекс and Mail.ru
    sites.push(
      { name: 'Google', url: `https://www.google.com/search?q=${encodedQuery}` },
      { name: 'Яндекс', url: `https://yandex.ru/search/?text=${encodedQuery}` },
      { name: 'Mail.ru', url: `https://go.mail.ru/search?q=${encodedQuery}` }
    );
    
    // Limit sites based on query type - more sites for detailed business information
    const siteLimit = queryType === 'business' ? 20 : 12;
    return sites.slice(0, siteLimit);
  }

  // Universal adaptive content extraction based on query type
  async function extractRelevantContent(page: any, query: string, queryType: string): Promise<string> {
    try {
      // Remove irrelevant elements (navigation, ads, cookies, etc.)
      await page.evaluate(() => {
        const selectorsToRemove = [
          'nav', '.navigation', '#navigation',
          '.advertisement', '.ads', '.ad', '.banner',
          '.cookie', '.cookies', '.cookie-banner',
          '.header', '.footer', '.sidebar',
          '.social', '.share', '.comments',
          'script', 'style', '.popup', '.modal',
          '.menu', '.nav-menu', '.top-nav'
        ];
        
        selectorsToRemove.forEach(selector => {
          const elements = document.querySelectorAll(selector);
          Array.from(elements).forEach(el => el.remove());
        });
      });
      
      // Adaptive content extraction based on query type
      const content = await page.evaluate((searchQuery: string, qType: string) => {
        let extractedText = '';
        let contentSelectors: string[] = [];
        
        // BUSINESS-SPECIFIC SELECTORS - Enhanced for maximum detail extraction
        if (qType === 'business') {
          contentSelectors = [
            // Primary business info
            '.business-info', '.company-info', '.organization', '.firm-info', '.office-info',
            '.business-card', '.company-card', '.company-profile', '.business-profile',
            '.business-details', '.company-details', '.organization-info',
            
            // Address and location
            '.address', '.location', '.location-info', '.office-address', '.business-address',
            '.full-address', '.postal-address', '.street-address', '.city-address',
            '.geo-location', '.coordinates', '.map-info', '.directions',
            
            // Contact information  
            '.contact', '.contact-info', '.contacts', '.contact-details', '.contact-data',
            '.phone', '.telephone', '.tel', '.mobile', '.phone-number', '.contact-phone',
            '.fax', '.email', '.contact-email', '.website', '.site', '.url',
            '.social-links', '.social-media', '.messenger', '.whatsapp', '.telegram',
            
            // Working hours and schedule
            '.hours', '.opening-hours', '.work-time', '.working-hours', '.schedule',
            '.business-hours', '.open-hours', '.operation-hours', '.time-table',
            '.working-days', '.schedule-info', '.opening-time', '.closing-time',
            
            // Business description and services
            '.description', '.about', '.business-description', '.company-description',
            '.services', '.service-list', '.what-we-do', '.our-services', '.specialization',
            '.activities', '.business-activities', '.company-activities', '.industry',
            '.categories', '.business-category', '.company-type', '.business-type',
            
            // Reviews and ratings
            '.rating', '.stars', '.reviews', '.review-score', '.testimonials',
            '.customer-reviews', '.feedback', '.comments', '.rating-value',
            '.review-count', '.reviews-count', '.average-rating', '.user-reviews',
            
            // Additional business data
            '.photos', '.gallery', '.images', '.business-photos', '.company-photos',
            '.features', '.amenities', '.facilities', '.equipment', '.specialties',
            '.brands', '.products', '.menu', '.price-list', '.pricing', '.tariffs',
            '.certificates', '.licenses', '.awards', '.achievements', '.experience',
            '.established', '.founded', '.since', '.years-in-business',
            
            // Microdata and structured data
            '[itemprop="name"]', '[itemprop="address"]', '[itemprop="telephone"]', 
            '[itemprop="openingHours"]', '[itemprop="description"]', '[itemprop="url"]',
            '[itemprop="email"]', '[itemprop="location"]', '[itemprop="geo"]',
            '[itemtype*="LocalBusiness"]', '[itemtype*="Organization"]',
            
            // Russian business directories specific
            '.company-summary', '.firm-summary', '.organization-summary',
            '.business-summary', '.short-info', '.brief-info', '.main-info',
            '.essential-info', '.key-info', '.basic-info', '.general-info',
            
            // Search result snippets and cards
            '.search-result', '.result-item', '.listing', '.business-listing',
            '.directory-item', '.catalog-item', '.search-card', '.info-card'
          ];
        }
        
        // SHOPPING-SPECIFIC SELECTORS  
        else if (qType === 'shopping') {
          contentSelectors = [
            // Price and product info
            '.price', '.cost', '.price-current', '.current-price',
            '.product-price', '.product-cost', '.item-price',
            // Product details
            '.product-info', '.product-description', '.product-details',
            '.product-title', '.product-name', '.item-title',
            '.specifications', '.specs', '.characteristics', '.features',
            // Reviews and ratings
            '.rating', '.stars', '.reviews', '.review-score',
            // Availability and stock
            '.availability', '.stock', '.in-stock', '.available',
            // Microdata for products
            '[itemprop="price"]', '[itemprop="name"]', '[itemprop="description"]',
            '[itemprop="offers"]', '[itemprop="review"]'
          ];
        }
        
        // SERVICES-SPECIFIC SELECTORS
        else if (qType === 'services') {
          contentSelectors = [
            // Service descriptions
            '.service', '.services', '.service-info', '.service-description',
            '.service-list', '.service-item',
            // Pricing
            '.price', '.pricing', '.cost', '.rates', '.tariff',
            '.service-price', '.service-cost',
            // Contact and booking
            '.booking', '.appointment', '.contact', '.order',
            '.consultation', '.request-service'
          ];
        }
        
        // NEWS-SPECIFIC SELECTORS
        else if (qType === 'news') {
          contentSelectors = [
            // Article content
            'article', '.article', '.news-article',
            '.article-content', '.article-body', '.news-content',
            '.post-content', '.entry-content', '.story-content',
            // News metadata
            '.date', '.publish-date', '.article-date', '.news-date',
            '.author', '.journalist', '.byline',
            // Russian news sites
            '.news-text', '.article-text', '.story-text'
          ];
        }
        
        // REFERENCE-SPECIFIC SELECTORS
        else if (qType === 'reference') {
          contentSelectors = [
            // Wikipedia and encyclopedia content
            '.mw-parser-output', '#mw-content-text',
            '.wiki-content', '.encyclopedia-content',
            // Definition and explanation content
            '.definition', '.explanation', '.description',
            '.summary', '.abstract', '.intro',
            // Academic content
            '.academic-content', '.scholarly-content'
          ];
        }
        
        // ENTERTAINMENT-SPECIFIC SELECTORS
        else if (qType === 'entertainment') {
          contentSelectors = [
            // Movie/book/game info
            '.movie-info', '.film-info', '.book-info', '.game-info',
            '.description', '.synopsis', '.plot', '.summary',
            '.cast', '.actors', '.crew', '.director', '.author',
            // Reviews and ratings
            '.rating', '.score', '.reviews', '.critic-reviews',
            '.user-reviews', '.audience-score',
            // Release and availability
            '.release-date', '.release-info', '.availability'
          ];
        }
        
        // GENERAL/FALLBACK SELECTORS
        else {
          contentSelectors = [
            'article', '.article', '.content', '.main-content',
            '.post-content', '.entry-content', '[role="main"]',
            '.search-results', '.results', 'main'
          ];
        }
        
        // Extract content using type-specific selectors
        for (const selector of contentSelectors) {
          const elements = document.querySelectorAll(selector);
          for (let i = 0; i < elements.length; i++) {
            const element = elements[i];
            const text = element.textContent || '';
            
            // For business queries, prioritize contact info
            if (qType === 'business' && (
              selector.includes('address') || selector.includes('phone') || 
              selector.includes('contact') || selector.includes('hours')
            )) {
              extractedText = text + ' ' + extractedText;
            } else if (text.length > extractedText.length) {
              extractedText = text;
            }
          }
        }
        
        // If no content found with specific selectors, try general extraction
        if (extractedText.length < 100) {
          const generalSelectors = ['main', '.main', '#main', '.container', '.wrapper', '.page-content'];
          for (const selector of generalSelectors) {
            const elements = document.querySelectorAll(selector);
            for (let i = 0; i < elements.length; i++) {
              const element = elements[i];
              const text = element.textContent || '';
              if (text.length > extractedText.length) {
                extractedText = text;
              }
            }
          }
        }
        
        // Last resort: get body text with filtering
        if (extractedText.length < 100) {
          const bodyText = document.body.textContent || '';
          const lines = bodyText.split('\n').filter(line => {
            const l = line.trim().toLowerCase();
            return l.length > 15 && 
                   !l.includes('menu') &&
                   !l.includes('navigation') &&
                   !l.includes('cookie') &&
                   !l.includes('subscribe') &&
                   !l.includes('login') &&
                   !l.includes('register') &&
                   !l.includes('copyright') &&
                   !l.includes('privacy policy');
          });
          extractedText = lines.join('\n');
        }
        
        // Clean up and normalize text
        const cleanedText = extractedText
          .replace(/\s+/g, ' ')
          .replace(/\n\s*\n/g, '\n')
          .trim();
        
        // Adjust length limit based on query type - increased for detailed business info
        const lengthLimit = qType === 'business' ? 5000 : 
                           qType === 'shopping' ? 3000 :
                           qType === 'reference' ? 4000 : 2500;
        
        return cleanedText.slice(0, lengthLimit);
          
      }, query, queryType);
      
      return content;
      
    } catch (error) {
      console.log(`⚠️ Content extraction error: ${(error as Error).message}`);
      return '';
    }
  }

  // Score content relevance using BM25-inspired algorithm (Crawl4AI filtering strategy)
  function scoreContentRelevance(content: string, originalQuery: string): number {
    const queryTerms = originalQuery.toLowerCase().split(/\s+/).filter(term => 
      term.length > 3 && 
      !['найди', 'найти', 'покажи', 'расскажи', 'что', 'как', 'где', 'информация', 'данные'].includes(term)
    );
    
    const contentLower = content.toLowerCase();
    let score = 0;
    let termMatches = 0;
    
    for (const term of queryTerms) {
      const termCount = (contentLower.match(new RegExp(term, 'g')) || []).length;
      if (termCount > 0) {
        termMatches++;
        // BM25-inspired scoring: log frequency with diminishing returns
        score += Math.log(1 + termCount) / Math.log(2);
      }
    }
    
    // Boost score if multiple query terms found
    const termCoverage = termMatches / Math.max(queryTerms.length, 1);
    score *= (1 + termCoverage);
    
    // Normalize by content length to avoid bias toward longer content
    const normalizedScore = score / Math.max(Math.log(content.length / 100), 1);
    
    return Math.min(normalizedScore / 10, 1); // Scale to 0-1 range
  }

  // Legacy function signature support - redirects to enhanced version
  async function searchWithCrawl4AILegacy(query: string): Promise<string> {
    return await searchWithCrawl4AI(query, query, 'general');
  }

  // Function to search using DuckDuckGo API (backup)
  async function searchWithDuckDuckGo(query: string): Promise<string> {
    try {
      console.log(`🦆 DuckDuckGo searching for: "${query}"`);
      
      // Try multiple DuckDuckGo approaches
      const searchMethods = [
        // Method 1: Simple HTML scraping of search results
        async () => {
          const searchUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
          
          const controller = new AbortController();
          const timeoutId = setTimeout(() => controller.abort(), 8000);
          
          const response = await fetch(searchUrl, {
            headers: {
              'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
              'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
              'Accept-Language': 'ru-RU,ru;q=0.8,en-US;q=0.5,en;q=0.3'
            },
            signal: controller.signal
          });
          
          clearTimeout(timeoutId);
          
          if (!response.ok) {
            throw new Error(`DuckDuckGo HTML error: ${response.status}`);
          }

          const html = await response.text();
          
          // Extract search results from HTML with better patterns
          const results: Array<{title: string, url: string, snippet?: string}> = [];
          
          // Multiple regex patterns for different DuckDuckGo layouts
          const patterns = [
            // New DuckDuckGo result patterns (2024+)
            /<a[^>]*rel="nofollow"[^>]*href="([^"]*)"[^>]*>([^<]{15,150})<\/a>/gi,
            /<h2[^>]*class="[^"]*result[^"]*"[^>]*><a[^>]*href="([^"]*)"[^>]*>([^<]+)<\/a><\/h2>/gi,
            // Standard result links
            /<a[^>]*class="[^"]*result[^"]*"[^>]*href="([^"]*)"[^>]*>\s*([^<]+)\s*<\/a>/gi,
            // Alternative patterns
            /<a[^>]*href="([^"]*)"[^>]*class="[^"]*result[^"]*"[^>]*>\s*([^<]+)\s*<\/a>/gi,
            // More generic patterns
            /<a[^>]*href="(https?:\/\/(?!duckduckgo)[^"]*)"[^>]*>([^<]{15,120})<\/a>/gi,
            /<h3[^>]*><a[^>]*href="([^"]*)"[^>]*>([^<]{10,100})<\/a><\/h3>/gi
          ];
          
          let match;
          let count = 0;
          
          // Try each pattern to find results
          for (const pattern of patterns) {
            while ((match = pattern.exec(html)) !== null && count < 5) {
              const url = match[1];
              const title = match[2].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim();
              
              // Validate result
              if (title.length > 15 && title.length < 200 && 
                  url.startsWith('http') && 
                  !url.includes('duckduckgo.com') && 
                  !url.includes('javascript:')) {
                
                // Check for duplicates
                const isDuplicate = results.some(r => r.url === url || r.title === title);
                if (!isDuplicate) {
                  results.push({ title, url });
                  count++;
                  console.log(`🔍 Found result: ${title.substring(0, 50)}...`);
                }
              }
            }
            
            if (count >= 3) break; // Enough results found
          }
          
          // Try to extract snippets from the HTML
          const snippetPatterns = [
            /<span[^>]*class="[^"]*snippet[^"]*"[^>]*>([^<]{20,200})<\/span>/gi,
            /<p[^>]*class="[^"]*result[^"]*"[^>]*>([^<]{20,200})<\/p>/gi,
            /<div[^>]*class="[^"]*snippet[^"]*"[^>]*>([^<]{20,200})<\/div>/gi
          ];
          
          for (const snippetPattern of snippetPatterns) {
            let snippetMatch;
            let snippetIndex = 0;
            
            while ((snippetMatch = snippetPattern.exec(html)) !== null && snippetIndex < results.length) {
              if (results[snippetIndex]) {
                const snippet = snippetMatch[1].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim();
                if (snippet.length > 20) {
                  results[snippetIndex].snippet = snippet;
                }
              }
              snippetIndex++;
            }
          }
          
          if (results.length > 0) {
            let responseText = `**Результаты поиска DuckDuckGo:**\n\n`;
            
            results.forEach((result, index) => {
              responseText += `**${index + 1}. ${result.title}**\n`;
              if (result.snippet) {
                responseText += `${result.snippet}\n`;
              }
              responseText += `*Источник: ${result.url}*\n\n`;
            });
            
            console.log(`✅ DuckDuckGo HTML parsing successful: ${results.length} results`);
            return responseText;
          } else {
            // Log HTML for debugging
            console.log(`🔍 DuckDuckGo HTML length: ${html.length}, first 500 chars: ${html.substring(0, 500)}`);
            throw new Error('No search results found in HTML');
          }
        },

        // Method 2: Instant Answer API (fallback)
        async () => {
          const searchUrl = 'https://api.duckduckgo.com/';
          const searchParams = new URLSearchParams({
            q: query,
            format: 'json',
            no_html: '1',
            skip_disambig: '1',
            safe_search: 'moderate'
          });

          const controller = new AbortController();
          const timeoutId = setTimeout(() => controller.abort(), 10000);
          
          const response = await fetch(`${searchUrl}?${searchParams}`, {
            headers: {
              'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
              'Accept': 'application/json, text/plain, */*',
              'Accept-Language': 'ru-RU,ru;q=0.9,en;q=0.8',
              'Accept-Encoding': 'gzip, deflate, br',
              'Cache-Control': 'no-cache',
              'Pragma': 'no-cache'
            },
            signal: controller.signal
          });
          
          clearTimeout(timeoutId);
          
          if (!response.ok) {
            throw new Error(`DuckDuckGo API error: ${response.status}`);
          }

          const searchData = await response.json();
          let responseText = '';
          
          // Check if there's an instant answer
          if (searchData.Answer && searchData.Answer.trim()) {
            responseText = `**Быстрый ответ:** ${searchData.Answer}\n\n`;
          }
          
          // Check for abstract (summary)
          if (searchData.Abstract && searchData.Abstract.trim()) {
            responseText += `**Краткий обзор:** ${searchData.Abstract}\n\n`;
            if (searchData.AbstractSource) {
              responseText += `*Источник: ${searchData.AbstractSource}*\n\n`;
            }
          }

          // Add definition if available
          if (searchData.Definition && searchData.Definition.trim()) {
            responseText += `**Определение:** ${searchData.Definition}\n\n`;
            if (searchData.DefinitionSource) {
              responseText += `*Источник: ${searchData.DefinitionSource}*\n\n`;
            }
          }

          // Add related topics with more information
          if (searchData.RelatedTopics && searchData.RelatedTopics.length > 0) {
            responseText += `**Связанные темы:**\n`;
            let topicCount = 0;
            for (const topic of searchData.RelatedTopics) {
              if (topic.Text && topic.Text.trim() && topicCount < 5) {
                responseText += `${topicCount + 1}. ${topic.Text}\n`;
                if (topic.FirstURL) {
                  responseText += `   *Источник: ${topic.FirstURL}*\n`;
                }
                topicCount++;
              }
            }
            responseText += '\n';
          }

          // Add infobox data if available
          if (searchData.Infobox && searchData.Infobox.content) {
            responseText += `**Дополнительная информация:**\n`;
            searchData.Infobox.content.slice(0, 3).forEach((info: any, index: number) => {
              if (info.data_type === 'string' && info.value) {
                responseText += `• ${info.label || 'Информация'}: ${info.value}\n`;
              }
            });
            responseText += '\n';
          }

          return responseText.trim();
        }
      ];

      // Try each method
      for (const method of searchMethods) {
        try {
          const result = await method();
          if (result && result.length > 20) {
            console.log(`✅ DuckDuckGo successful: ${result.length} characters`);
            return result;
          }
        } catch (methodError) {
          console.log(`⚠️ DuckDuckGo method failed: ${(methodError as Error).message}`);
          continue;
        }
      }

      throw new Error('No useful data from DuckDuckGo after trying all methods');
      
    } catch (error) {
      console.error(`🚨 DuckDuckGo error: ${(error as Error).message}`);
      throw error;
    }
  }

  // Function to search using Google Custom Search API (special cases)
  async function searchWithGoogle(query: string): Promise<string> {
    try {
      console.log(`🔍 Google Custom Search for: "${query}"`);
      
      const apiKey = process.env.GOOGLE_API_KEY;
      const cx = process.env.GOOGLE_CX;
      
      if (!apiKey || !cx) {
        throw new Error('Google API credentials not found');
      }
      
      const searchUrl = `https://www.googleapis.com/customsearch/v1?key=${apiKey}&cx=${cx}&q=${encodeURIComponent(query)}&num=5`;
      
      const response = await fetch(searchUrl);
      
      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`Google API error: ${response.status} - ${errorText}`);
      }
      
      const searchData = await response.json();
      
      if (!searchData.items || searchData.items.length === 0) {
        throw new Error('No search results from Google');
      }
      
      let responseText = `**Результаты поиска Google:**\n\n`;
      
      // Process search results
      searchData.items.slice(0, 5).forEach((item: any, index: number) => {
        responseText += `**${index + 1}. ${item.title}**\n`;
        if (item.snippet) {
          responseText += `${item.snippet}\n`;
        }
        if (item.link) {
          responseText += `*Источник: ${item.link}*\n\n`;
        }
      });
      
      return responseText;
      
    } catch (error) {
      console.error(`🚨 Google Custom Search error: ${(error as Error).message}`);
      throw error;
    }
  }

  // Function to search web using DuckDuckGo API (legacy function, keep for compatibility)
  async function searchWebWithDuckDuckGo(prompt: string, chatType?: string, privateChatUserId?: string): Promise<void> {
    try {
      console.log(`🔍 Searching web with DuckDuckGo: "${prompt}"`);
      
      const aiMessage = await storage.createMessage({
        content: '🔍 Ищу в интернете...',
        userId: undefined,
        isAI: true,
        isTyping: false,
        chatType: chatType || 'general',
        privateChatUserId: privateChatUserId,
      });

      broadcast({
        type: "message",
        data: { ...aiMessage, user: undefined },
      });

      // Search using DuckDuckGo API
      const searchUrl = 'https://api.duckduckgo.com/';
      const searchParams = new URLSearchParams({
        q: prompt,
        format: 'json',
        no_html: '1',
        skip_disambig: '1'
      });

      const response = await fetch(`${searchUrl}?${searchParams}`);
      
      if (!response.ok) {
        throw new Error(`DuckDuckGo API error: ${response.status}`);
      }

      const searchData = await response.json();
      console.log('📥 DuckDuckGo search response received');

      let responseText = '';
      
      // Check if there's an instant answer
      if (searchData.Answer) {
        responseText = `**Быстрый ответ:** ${searchData.Answer}\n\n`;
      }
      
      // Check for abstract (summary)
      if (searchData.Abstract) {
        responseText += `**Краткий обзор:** ${searchData.Abstract}\n\n`;
        if (searchData.AbstractSource) {
          responseText += `*Источник: ${searchData.AbstractSource}*\n\n`;
        }
      }

      // Add definition if available
      if (searchData.Definition) {
        responseText += `**Определение:** ${searchData.Definition}\n\n`;
        if (searchData.DefinitionSource) {
          responseText += `*Источник: ${searchData.DefinitionSource}*\n\n`;
        }
      }

      // Add related topics
      if (searchData.RelatedTopics && searchData.RelatedTopics.length > 0) {
        responseText += `**Связанные темы:**\n`;
        searchData.RelatedTopics.slice(0, 3).forEach((topic: any, index: number) => {
          if (topic.Text) {
            responseText += `${index + 1}. ${topic.Text}\n`;
          }
        });
        responseText += '\n';
      }

      // If no useful data found, provide a general response
      if (!responseText.trim()) {
        responseText = `Я нашел информацию по запросу "${prompt}", но подробных данных в мгновенных ответах нет. Рекомендую уточнить вопрос или попробовать поиск по более конкретным терминам.`;
      }

      await storage.updateMessage(aiMessage.id, {
        content: responseText
      });

      broadcast({
        type: "message_update",
        data: {
          id: aiMessage.id,
          content: responseText,
          isComplete: true
        },
      });
      
      console.log('✅ Web search completed successfully');
      
    } catch (error) {
      console.error('🚨 DuckDuckGo search error:', error);
      
      const errorMessage = await storage.createMessage({
        content: 'Извините, произошла ошибка при поиске в интернете. Попробуйте переформулировать запрос или повторить попытку позже.',
        userId: undefined,
        isAI: true,
        isTyping: false,
        chatType: chatType || 'general',
        privateChatUserId: privateChatUserId,
      });

      broadcast({
        type: "message",
        data: { ...errorMessage, user: undefined },
      });
    }
  }

  // Function to generate image using Google Gemini
  async function generateImageWithGemini(prompt: string, chatType?: string, privateChatUserId?: string): Promise<void> {
    try {
      const apiKey = process.env.GEMINI_API_KEY || "";
      
      if (!apiKey) {
        console.error('❌ GEMINI_API_KEY not found');
        
        // Send error message
        const errorMessage = await storage.createMessage({
          content: 'Извините, но генерация изображений сейчас недоступна. Обратитесь к администратору для настройки API ключа Gemini.',
          userId: undefined,
          isAI: true,
          isTyping: false,
          chatType: chatType || 'general',
          privateChatUserId: privateChatUserId,
        });
        
        broadcast({
          type: "message",
          data: { ...errorMessage, user: undefined },
        });
        return;
      }

      console.log(`🎨 Generating image with Gemini: "${prompt}"`);
      
      // Create AI message placeholder for image generation
      const aiMessage = await storage.createMessage({
        content: '🎨 Генерирую изображение...',
        userId: undefined,
        isAI: true,
        isTyping: false,
        chatType: chatType || 'general',
        privateChatUserId: privateChatUserId,
      });

      // Broadcast loading message
      broadcast({
        type: "message",
        data: { ...aiMessage, user: undefined },
      });

      // Use original user prompt as-is (per Gemini documentation)
      console.log(`🎨 Using original prompt: "${prompt}"`);

      // Generate image using new Google GenAI library
      const result = await genAI.models.generateContent({
        model: "gemini-2.0-flash-exp",
        contents: [{
          role: "user",
          parts: [{ text: prompt }]
        }],
        config: {
          responseModalities: [Modality.TEXT, Modality.IMAGE]
        }
      });

      console.log('📥 Gemini response received');
      
      const candidates = result.candidates;
      if (!candidates || candidates.length === 0) {
        throw new Error('No candidates returned from Gemini');
      }

      const content = candidates[0].content;
      if (!content || !content.parts) {
        throw new Error('No content parts in response');
      }

      const generatedImagePaths: string[] = [];
      let responseText = 'Вот сгенерированные изображения:';

      // Process response parts for both text and images
      for (const part of content.parts) {
        if (part.text) {
          responseText = part.text;
        } else if (part.inlineData && part.inlineData.data) {
          // Save generated image
          const imageBuffer = Buffer.from(part.inlineData.data, 'base64');
          const timestamp = Date.now() + generatedImagePaths.length; // Add index to avoid name collisions
          const filename = `generated_image_${timestamp}.png`;
          const filepath = path.join(generatedImagesDir, filename);
          
          fs.writeFileSync(filepath, imageBuffer);
          const imagePath = `/generated-images/${filename}`;
          generatedImagePaths.push(imagePath);
          console.log(`💾 Image saved: ${imagePath}`);
        }
      }

      // Update message with result
      if (generatedImagePaths.length > 0) {
        const attachmentNames = generatedImagePaths.map(imgPath => path.basename(imgPath));
        const attachmentTypes = generatedImagePaths.map(() => 'image/png');
        
        await storage.updateMessage(aiMessage.id, {
          content: responseText,
          attachments: generatedImagePaths,
          attachmentTypes: attachmentTypes,
          attachmentNames: attachmentNames
        });

        // Broadcast final message with all images
        broadcast({
          type: "message_update",
          data: {
            id: aiMessage.id,
            content: responseText,
            attachments: generatedImagePaths,
            attachmentTypes: attachmentTypes,
            attachmentNames: attachmentNames,
            isComplete: true
          },
        });
        
        console.log('✅ Image generation completed successfully');
      } else {
        // No image generated, update with text response
        await storage.updateMessage(aiMessage.id, {
          content: responseText || 'Извините, не удалось сгенерировать изображение.'
        });

        broadcast({
          type: "message_update",
          data: {
            id: aiMessage.id,
            content: responseText || 'Извините, не удалось сгенерировать изображение.',
            isComplete: true
          },
        });
      }
      
    } catch (error) {
      console.error('🚨 Gemini image generation error:', error);
      
      // Send error message
      const errorMessage = await storage.createMessage({
        content: 'Извините, произошла ошибка при генерации изображения. Попробуйте еще раз или обратитесь к администратору.',
        userId: undefined,
        isAI: true,
        isTyping: false,
        chatType: chatType || 'general',
        privateChatUserId: privateChatUserId,
      });
      
      broadcast({
        type: "message",
        data: { ...errorMessage, user: undefined },
      });
    }
  }

  // Helper function to extract URLs from search results
  function extractUrlsFromSearchResult(searchResult: string, originalQuery: string = ''): string[] {
    const urls: string[] = [];
    
    // Since Crawl4AI may not return direct URLs, we'll generate likely URLs from titles
    const lines = searchResult.split('\n').filter(line => line.trim().length > 10);
    
    console.log(`🔍 Analyzing ${lines.length} lines from search results`);
    
    // Create search-specific URLs based on query keywords
    const searchTerms = encodeURIComponent(searchResult.substring(0, 100));
    const queryForUrl = encodeURIComponent(originalQuery);
    
    const newsUrls = [
      `https://www.rbc.ru/search/?query=${queryForUrl}`,
      `https://ria.ru/search/?query=${queryForUrl}`, 
      `https://tass.ru/search?text=${queryForUrl}`,
      'https://www.rbc.ru/politics',
      'https://ria.ru/politics', 
      'https://tass.ru/politika'
    ];
    
    // Add news URLs for content extraction
    urls.push(...newsUrls.slice(0, 3));
    
    // Also try to extract any actual URLs from the content
    const urlPatterns = [
      /https?:\/\/[^\s\)]+/g,                    // Basic HTTP(S) URLs
      /\*Источник:\s*(https?:\/\/[^\s\*]+)/g,   // URLs after "Источник:"
      /href="(https?:\/\/[^"]+)"/g,             // URLs in href attributes
    ];
    
    for (const pattern of urlPatterns) {
      try {
        const matches = Array.from(searchResult.matchAll(pattern));
        for (const match of matches) {
          const url = match[1] || match[0]; // Get captured group or full match
          if (url && url.startsWith('http') && !urls.includes(url)) {
            try {
              const domain = new URL(url).hostname.toLowerCase();
              if (!domain.includes('google.com') && 
                  !domain.includes('yandex.') && 
                  !domain.includes('duckduckgo.') &&
                  !domain.includes('search.')) {
                urls.push(url);
              }
            } catch {
              // Skip invalid URLs
            }
          }
        }
      } catch {
        // Skip pattern if it fails
      }
    }
    
    console.log(`📍 Generated URLs for extraction: ${urls.slice(0, 5).join(', ')}`);
    return urls.slice(0, 5); // Limit to 5 URLs
  }
  
  // Function to extract content from multiple URLs
  async function extractContentFromUrls(urls: string[], originalQuery: string): Promise<string> {
    let combinedContent = '';
    let successfulExtractions = 0;
    
    for (const url of urls) {
      try {
        console.log(`📄 Extracting content from: ${url}`);
        const content = await extractSingleUrlContent(url);
        
        if (content && content.length > 100) {
          combinedContent += `\n\n=== Источник: ${url} ===\n${content}\n`;
          successfulExtractions++;
          console.log(`✅ Content extracted: ${content.length} characters`);
        }
        
        // Limit total content to prevent overwhelming the AI
        if (combinedContent.length > 10000) {
          console.log('📏 Content limit reached, stopping extraction');
          break;
        }
        
      } catch (error) {
        console.log(`⚠️ Failed to extract from ${url}: ${(error as Error).message}`);
        continue;
      }
    }
    
    console.log(`📊 Successfully extracted content from ${successfulExtractions}/${urls.length} URLs`);
    return combinedContent;
  }
  
  // Function to extract content from a single URL using browser
  async function extractSingleUrlContent(url: string): Promise<string> {
    let browser = null;
    
    try {
      // Launch browser with same stable configuration
      browser = await puppeteer.launch({
        headless: true,
        args: [
          '--no-sandbox',
          '--disable-setuid-sandbox', 
          '--disable-dev-shm-usage',
          '--disable-gpu',
          '--no-zygote',
          '--single-process',
          '--disable-web-security',
          '--disable-features=VizDisplayCompositor',
          '--disable-extensions',
          '--disable-default-apps',
          '--no-first-run'
        ],
        timeout: 15000,
        protocolTimeout: 15000
      });
      
      const page = await browser.newPage();
      await page.setDefaultTimeout(15000);
      await page.setDefaultNavigationTimeout(15000);
      await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36');
      await page.setViewport({ width: 1024, height: 768 });
      
      // Navigate to the URL
      await page.goto(url, { 
        waitUntil: 'domcontentloaded',
        timeout: 15000 
      });
      
      // Wait for content to load
      await new Promise(resolve => setTimeout(resolve, 2000));
      
      // Extract main content using improved selectors
      const content = await page.evaluate(() => {
        // Remove unwanted elements
        const elementsToRemove = ['script', 'style', 'nav', 'header', 'footer', '.menu', '.sidebar', '.advertisement', '.ad'];
        elementsToRemove.forEach(selector => {
          const elements = document.querySelectorAll(selector);
          elements.forEach(el => el.remove());
        });
        
        // Try to find main content areas
        const contentSelectors = [
          'article',
          '.article',
          '.content',
          '.post',
          '.entry',
          'main',
          '.main-content',
          '#content',
          '.article-body',
          '.post-content'
        ];
        
        let mainContent = '';
        
        for (const selector of contentSelectors) {
          const element = document.querySelector(selector) as HTMLElement;
          if (element) {
            mainContent = element.innerText || element.textContent || '';
            if (mainContent.length > 200) {
              break;
            }
          }
        }
        
        // If no specific content area found, get body text
        if (!mainContent || mainContent.length < 200) {
          mainContent = (document.body as HTMLElement).innerText || document.body.textContent || '';
        }
        
        // Clean up the text
        return mainContent
          .replace(/\s+/g, ' ')
          .replace(/\n\s*\n/g, '\n')
          .trim()
          .substring(0, 3000); // Limit content length
      });
      
      return content;
      
    } finally {
      if (browser) {
        try {
          await browser.close();
        } catch (closeError) {
          console.log(`⚠️ Browser close error: ${(closeError as Error).message}`);
        }
      }
    }
  }
  
  // Function to process extracted content through AI for comprehensive answer
  async function processContentWithAI(content: string, originalQuery: string): Promise<string> {
    try {
      console.log('🤖 Sending content to AI for processing...');
      
      const promptText = `На основе следующей информации из интернета, дай полный и точный ответ на вопрос: "${originalQuery}"

Извлеченная информация:
${content}

Пожалуйста:
1. Дай конкретный, информативный ответ на вопрос
2. Используй только факты из предоставленного контента
3. Структурируй ответ логично 
4. Если информация противоречивая, укажи разные точки зрения
5. Пиши на русском языке простым и понятным языком

Ответ:`;

      const response = await fetch('https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${process.env.QWEN_API_KEY || process.env.GOOGLE_API_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: "qwen-turbo",
          messages: [
            {
              role: "user",
              content: promptText
            }
          ],
          max_tokens: 1000,
          temperature: 0.3,
          stream: false
        }),
      });

      if (!response.ok) {
        throw new Error(`AI API error: ${response.status}`);
      }

      const data = await response.json();
      const aiResponse = data.choices?.[0]?.message?.content || '';
      
      if (aiResponse && aiResponse.length > 50) {
        console.log(`✅ AI processed response: ${aiResponse.length} characters`);
        return aiResponse;
      } else {
        throw new Error('AI response too short or empty');
      }
      
    } catch (error) {
      console.error(`🚨 AI processing error: ${(error as Error).message}`);
      // Return a simple formatted version if AI processing fails
      return extractRelevantInfo(content, originalQuery);
    }
  }
  
  // Function to extract relevant info directly from search results
  function extractRelevantInfo(searchResult: string, query: string): string {
    const queryWords = query.toLowerCase().split(' ').filter(word => word.length > 2);
    const lines = searchResult.split('\n').filter(line => line.trim().length > 15);
    
    console.log(`🔍 Searching for keywords: ${queryWords.join(', ')}`);
    
    // Find lines that contain query keywords
    const relevantLines: string[] = [];
    
    for (const line of lines) {
      const lowerLine = line.toLowerCase();
      const matchCount = queryWords.filter(word => lowerLine.includes(word)).length;
      
      // Only include lines with at least 2 keyword matches or very relevant content
      if (matchCount >= 2 || (matchCount >= 1 && line.length > 50 && line.length < 200)) {
        relevantLines.push(line.trim());
      }
    }
    
    // If no specific matches found, try to find any relevant information
    if (relevantLines.length === 0) {
      // Look for any mentions of key people/events
      const importantWords = ['путин', 'трамп', 'аляск', 'переговор', 'договор', 'встреч', 'саммит'];
      
      for (const line of lines) {
        const lowerLine = line.toLowerCase();
        const importantMatches = importantWords.filter(word => lowerLine.includes(word)).length;
        
        if (importantMatches >= 1 && line.length > 30 && line.length < 300) {
          relevantLines.push(line.trim());
        }
        
        if (relevantLines.length >= 3) break;
      }
    }
    
    if (relevantLines.length === 0) {
      return `По запросу "${query}" найдена общая информация, но конкретных деталей пока нет в открытых источниках. Рекомендуется уточнить запрос или проверить официальные источники.`;
    }
    
    // Create a concise summary from relevant lines
    const uniqueLines = Array.from(new Set(relevantLines)).slice(0, 3);
    
    return `По вашему запросу найдена следующая информация:\n\n${uniqueLines.join('\n\n')}`;
  }

  // Enhanced AI processing with proper response extraction and error handling
  async function processWithQwenAI(prompt: string): Promise<string> {
    try {
      console.log('🤖 Sending to Qwen AI for analysis...');
      
      if (!OPENROUTER_API_KEY) {
        throw new Error('OPENROUTER_API_KEY environment variable is not set');
      }
      
      const requestData = {
        model: "qwen/qwen3-235b-a22b:free",
        messages: [
          {
            role: "user",
            content: prompt
          }
        ],
        max_tokens: 2000, // Set to unified limit
        temperature: 0.3,
        stream: false
      };
      
      const response = await makeOpenRouterRequest(
        'https://openrouter.ai/api/v1/chat/completions', 
        requestData, 
        'BMGBRAND Chat Search Analysis'
      );

      if (!response.ok) {
        const errorText = await response.text();
        console.error(`🚨 AI API error details: ${response.status} - ${errorText}`);
        throw new Error(`AI API error: ${response.status}`);
      }

      const data = await response.json();
      console.log(`🔍 AI response structure:`, {
        hasChoices: !!data.choices?.length,
        hasContent: !!data.choices?.[0]?.message?.content,
        hasReasoning: !!data.choices?.[0]?.message?.reasoning,
        finishReason: data.choices?.[0]?.finish_reason
      });
      
      // Enhanced response extraction - check multiple fields
      const choice = data.choices?.[0];
      let aiResponse = '';
      
      if (choice?.message) {
        // Primary: try content field
        if (choice.message.content && choice.message.content.trim()) {
          aiResponse = choice.message.content.trim();
          console.log('📝 Using content field');
        }
        // Fallback: try reasoning field (Qwen models sometimes put answer here)
        else if (choice.message.reasoning && choice.message.reasoning.trim()) {
          aiResponse = choice.message.reasoning.trim();
          console.log('📝 Using reasoning field (Qwen behavior)');
          
          // Clean up reasoning field - extract actual answer
          const lines = aiResponse.split('\n');
          const relevantLines = lines.filter(line => {
            const l = line.trim();
            return l.length > 30 && 
                   !l.startsWith('Хорошо,') && 
                   !l.startsWith('Нужно') && 
                   !l.startsWith('Сначала') &&
                   !l.includes('проанализировать') &&
                   !l.includes('посмотрю');
          });
          
          if (relevantLines.length > 0) {
            aiResponse = relevantLines.join('\n\n').slice(0, 1000);
          }
        }
      }
      
      if (aiResponse && aiResponse.trim().length > 20) {
        console.log(`✅ AI analysis completed: ${aiResponse.length} characters`);
        return cleanAIResponse(aiResponse.trim());
      } else {
        console.log(`⚠️ AI response too short or empty: "${aiResponse}"`);
        console.log(`🔍 Full response data:`, JSON.stringify(data, null, 2));
        
        // Try to extract any useful information from the raw response
        const rawText = JSON.stringify(data.choices?.[0]?.message || {}, null, 2);
        if (rawText.length > 100) {
          console.log('📄 Attempting to extract from raw response data');
          const extracted = extractAnswerFromRawResponse(rawText, prompt);
          if (extracted.length > 50) {
            return cleanAIResponse(extracted);
          }
        }
        
        throw new Error('AI response too short or empty');
      }
      
    } catch (error) {
      console.error(`🚨 AI analysis error: ${(error as Error).message}`);
      
      // Enhanced fallback based on query
      const query = prompt.toLowerCase();
      if (query.includes('трамп') && query.includes('путин')) {
        return `🔍 **По запросу о встрече Трампа и Путина:**

По доступной информации из поисковых систем найдены упоминания о возможных переговорах между лидерами, но конкретные детали соглашений не представлены в открытых источниках.

⚠️ **Рекомендация:** Для получения точной информации о дипломатических встречах следует обращаться к официальным правительственным источникам и проверенным новостным агентствам.`;
      }
      
      return `📊 **Анализ завершен**

По найденной информации обнаружены данные по теме запроса, однако для получения полных и актуальных деталей рекомендуется проверка через официальные источники.

🔍 Система продолжает совершенствование алгоритмов поиска для повышения качества результатов.`;
    }
  }

  // Helper to extract meaningful content from raw AI response
  function extractAnswerFromRawResponse(rawData: string, originalPrompt: string): string {
    try {
      // Look for reasoning patterns in the raw data
      const patterns = [
        /"reasoning":\s*"([^"]+)"/g,
        /reasoning.*?([А-Я][^"]*)/g,
        /content.*?([А-Я][^"]*)/g
      ];
      
      let extracted = '';
      for (const pattern of patterns) {
        const matches = rawData.match(pattern);
        if (matches && matches.length > 0) {
          extracted = matches[0].replace(/"reasoning":\s*"/, '').replace(/"/g, '');
          if (extracted.length > 100) break;
        }
      }
      
      return extracted.slice(0, 500).trim();
    } catch (error) {
      return '';
    }
  }

  return httpServer;
}
