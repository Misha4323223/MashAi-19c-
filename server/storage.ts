import { type User, type InsertUser, type Message, type InsertMessage, type MessageWithUser, type ConversationSummary, type InsertSummary, users, messages, conversationSummaries } from "@shared/schema";
import { randomUUID } from "crypto";
import { neon } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-http";
import { eq, desc, and, sql } from "drizzle-orm";

export interface IStorage {
  // User operations
  getUser(id: string): Promise<User | undefined>;
  getUserByUsername(username: string): Promise<User | undefined>;
  createUser(user: InsertUser): Promise<User>;
  updateUserOnlineStatus(id: string, isOnline: boolean): Promise<void>;
  updateUserInteractions(id: string): Promise<void>;
  getAllUsers(): Promise<User[]>;
  
  // Message operations
  createMessage(message: InsertMessage): Promise<Message>;
  getMessages(limit?: number, chatType?: string, userId?: string): Promise<MessageWithUser[]>;
  updateMessage(id: string, updates: Partial<InsertMessage>): Promise<void>;
  updateMessageTyping(userId: string, isTyping: boolean): Promise<void>;
  deleteTypingMessages(): Promise<void>;
  clearAll(): Promise<void>;
  clearMessagesByChatType(chatType: string, userId?: string): Promise<void>;
  
  // AI Memory operations
  getMessageCount(chatType: string, userId?: string): Promise<number>;
  createSummary(summary: InsertSummary): Promise<ConversationSummary>;
  getSummaries(chatType: string, userId?: string, limit?: number): Promise<ConversationSummary[]>;
  getMessagesForSummary(chatType: string, startIndex: number, endIndex: number, userId?: string): Promise<MessageWithUser[]>;
  getLastSummaryIndex(chatType: string, userId?: string): Promise<number>;
}

export class MemStorage implements IStorage {
  private users: Map<string, User>;
  private messages: Map<string, Message>;
  private summaries: Map<string, ConversationSummary>;

  constructor() {
    this.users = new Map();
    this.messages = new Map();
    this.summaries = new Map();
  }

  async getUser(id: string): Promise<User | undefined> {
    return this.users.get(id);
  }

  async getUserByUsername(username: string): Promise<User | undefined> {
    return Array.from(this.users.values()).find(
      (user) => user.username === username,
    );
  }

  async createUser(insertUser: InsertUser): Promise<User> {
    const id = randomUUID();
    const user: User = { 
      ...insertUser, 
      id,
      lastSeen: new Date(),
      avatar: insertUser.avatar || null,
      isOnline: insertUser.isOnline || false,
      favoriteStyles: insertUser.favoriteStyles || null,
      communicationStyle: insertUser.communicationStyle || "standard",
      totalInteractions: 0,
    };
    this.users.set(id, user);
    return user;
  }

  async updateUserOnlineStatus(id: string, isOnline: boolean): Promise<void> {
    const user = this.users.get(id);
    if (user) {
      user.isOnline = isOnline;
      user.lastSeen = new Date();
      this.users.set(id, user);
    }
  }

  async updateUserInteractions(id: string): Promise<void> {
    const user = this.users.get(id);
    if (user) {
      user.totalInteractions = (user.totalInteractions || 0) + 1;
      this.users.set(id, user);
    }
  }

  async getAllUsers(): Promise<User[]> {
    return Array.from(this.users.values());
  }

  async createMessage(insertMessage: InsertMessage): Promise<Message> {
    const id = randomUUID();
    const message: Message = {
      ...insertMessage,
      id,
      timestamp: new Date(),
      userId: insertMessage.userId || null,
      isAI: insertMessage.isAI || false,
      isTyping: insertMessage.isTyping || false,
      chatType: insertMessage.chatType || "general",
      privateChatUserId: insertMessage.privateChatUserId || null,
      attachments: insertMessage.attachments || null,
      attachmentTypes: insertMessage.attachmentTypes || null,
      attachmentNames: insertMessage.attachmentNames || null,
      originalImageUrl: insertMessage.originalImageUrl || null,
      editPrompt: insertMessage.editPrompt || null,
    };
    this.messages.set(id, message);
    return message;
  }

  async getMessages(limit: number = 50, chatType: string = "general", userId?: string): Promise<MessageWithUser[]> {
    let messages = Array.from(this.messages.values())
      .filter(msg => !msg.isTyping)
      .filter(msg => {
        if (chatType === "private") {
          return msg.chatType === "private" && msg.privateChatUserId === userId;
        }
        return msg.chatType === "general" || msg.chatType === null;
      })
      .sort((a, b) => (a.timestamp?.getTime() || 0) - (b.timestamp?.getTime() || 0))
      .slice(-limit);

    return messages.map(message => ({
      ...message,
      user: message.userId ? this.users.get(message.userId) : undefined,
    }));
  }

  async updateMessage(id: string, updates: Partial<InsertMessage>): Promise<void> {
    const message = this.messages.get(id);
    if (message) {
      const updatedMessage = { ...message, ...updates };
      this.messages.set(id, updatedMessage);
    }
  }

  async updateMessageTyping(userId: string, isTyping: boolean): Promise<void> {
    // Remove existing typing messages for this user
    const messagesToDelete: string[] = [];
    this.messages.forEach((message, id) => {
      if (message.userId === userId && message.isTyping) {
        messagesToDelete.push(id);
      }
    });
    messagesToDelete.forEach(id => this.messages.delete(id));

    // Add new typing message if typing
    if (isTyping) {
      const id = randomUUID();
      const message: Message = {
        id,
        content: "",
        userId,
        isAI: false,
        timestamp: new Date(),
        isTyping: true,
        chatType: "general",
        privateChatUserId: null,
        attachments: null,
        attachmentTypes: null,
        attachmentNames: null,
        originalImageUrl: null,
        editPrompt: null,
      };
      this.messages.set(id, message);
    }
  }

  async deleteTypingMessages(): Promise<void> {
    const messagesToDelete: string[] = [];
    this.messages.forEach((message, id) => {
      if (message.isTyping) {
        messagesToDelete.push(id);
      }
    });
    messagesToDelete.forEach(id => this.messages.delete(id));
  }

  // Helper method to clear all data
  async clearAll(): Promise<void> {
    this.users.clear();
    this.messages.clear();
  }

  // Clear messages by chat type
  async clearMessagesByChatType(chatType: string, userId?: string): Promise<void> {
    const messagesToDelete: string[] = [];
    this.messages.forEach((message, id) => {
      if (chatType === "private") {
        if (message.chatType === "private" && message.privateChatUserId === userId) {
          messagesToDelete.push(id);
        }
      } else if (chatType === "general") {
        if (message.chatType === "general" || message.chatType === null) {
          messagesToDelete.push(id);
        }
      }
    });
    messagesToDelete.forEach(id => this.messages.delete(id));
  }

  // AI Memory operations (simple in-memory implementation)
  async getMessageCount(chatType: string, userId?: string): Promise<number> {
    let count = 0;
    this.messages.forEach(message => {
      if (chatType === "private" && userId) {
        if (message.chatType === "private" && message.privateChatUserId === userId && !message.isTyping) {
          count++;
        }
      } else if (chatType === "general") {
        if ((message.chatType === "general" || message.chatType === null) && !message.isTyping) {
          count++;
        }
      }
    });
    return count;
  }

  async createSummary(insertSummary: InsertSummary): Promise<ConversationSummary> {
    const id = randomUUID();
    const summary: ConversationSummary = {
      ...insertSummary,
      id,
      userId: insertSummary.userId || null,
      createdAt: new Date(),
    };
    this.summaries.set(id, summary);
    return summary;
  }

  async getSummaries(chatType: string, userId?: string, limit: number = 10): Promise<ConversationSummary[]> {
    const filtered: ConversationSummary[] = [];
    this.summaries.forEach(summary => {
      if (chatType === "private" && userId) {
        if (summary.chatType === "private" && summary.userId === userId) {
          filtered.push(summary);
        }
      } else if (chatType === "general") {
        if (summary.chatType === "general") {
          filtered.push(summary);
        }
      }
    });
    return filtered.sort((a, b) => (b.createdAt?.getTime() || 0) - (a.createdAt?.getTime() || 0)).slice(0, limit);
  }

  async getMessagesForSummary(chatType: string, startIndex: number, endIndex: number, userId?: string): Promise<MessageWithUser[]> {
    // Simple implementation - return all messages in range 
    const allMessages = Array.from(this.messages.values())
      .filter(message => {
        if (chatType === "private" && userId) {
          return message.chatType === "private" && message.privateChatUserId === userId && !message.isTyping;
        } else {
          return (message.chatType === "general" || message.chatType === null) && !message.isTyping;
        }
      })
      .sort((a, b) => a.timestamp!.getTime() - b.timestamp!.getTime())
      .slice(startIndex, endIndex + 1);

    return allMessages.map(message => ({ ...message, user: undefined }));
  }

  async getLastSummaryIndex(chatType: string, userId?: string): Promise<number> {
    const summaries = await this.getSummaries(chatType, userId, 1);
    return summaries.length > 0 ? summaries[0].endMessageIndex : 0;
  }
}

// PostgreSQL Storage Implementation
export class PostgresStorage implements IStorage {
  private db: ReturnType<typeof drizzle>;

  constructor() {
    if (!process.env.DATABASE_URL) {
      throw new Error("DATABASE_URL environment variable is required");
    }
    const sql = neon(process.env.DATABASE_URL);
    this.db = drizzle(sql);
  }

  async getUser(id: string): Promise<User | undefined> {
    const result = await this.db.select().from(users).where(eq(users.id, id)).limit(1);
    return result[0];
  }

  async getUserByUsername(username: string): Promise<User | undefined> {
    const result = await this.db.select().from(users).where(eq(users.username, username)).limit(1);
    return result[0];
  }

  async createUser(insertUser: InsertUser): Promise<User> {
    const result = await this.db.insert(users).values(insertUser).returning();
    return result[0];
  }

  async updateUserOnlineStatus(id: string, isOnline: boolean): Promise<void> {
    await this.db.update(users)
      .set({ isOnline, lastSeen: new Date() })
      .where(eq(users.id, id));
  }

  async updateUserInteractions(id: string): Promise<void> {
    await this.db.update(users).set({ 
      totalInteractions: sql`${users.totalInteractions} + 1`
    }).where(eq(users.id, id));
  }

  async getAllUsers(): Promise<User[]> {
    return await this.db.select().from(users);
  }

  async createMessage(insertMessage: InsertMessage): Promise<Message> {
    const result = await this.db.insert(messages).values(insertMessage).returning();
    return result[0];
  }

  async getMessages(limit: number = 50, chatType: string = "general", userId?: string): Promise<MessageWithUser[]> {
    let baseQuery = this.db
      .select({
        id: messages.id,
        content: messages.content,
        userId: messages.userId,
        isAI: messages.isAI,
        timestamp: messages.timestamp,
        isTyping: messages.isTyping,
        chatType: messages.chatType,
        privateChatUserId: messages.privateChatUserId,
        attachments: messages.attachments,
        attachmentTypes: messages.attachmentTypes,
        attachmentNames: messages.attachmentNames,
        originalImageUrl: messages.originalImageUrl,
        editPrompt: messages.editPrompt,
        user: {
          id: users.id,
          username: users.username,
          displayName: users.displayName,
          role: users.role,
          avatar: users.avatar,
          isOnline: users.isOnline,
          lastSeen: users.lastSeen,
        }
      })
      .from(messages)
      .leftJoin(users, eq(messages.userId, users.id));

    let conditions = [eq(messages.isTyping, false)];

    if (chatType === "private" && userId) {
      conditions.push(eq(messages.chatType, "private"));
      conditions.push(eq(messages.privateChatUserId, userId));
    } else {
      conditions.push(eq(messages.chatType, "general"));
    }

    const result = await baseQuery
      .where(and(...conditions))
      .orderBy(desc(messages.timestamp))
      .limit(limit);

    return result.reverse().map(row => ({
      id: row.id,
      content: row.content,
      userId: row.userId,
      isAI: row.isAI,
      timestamp: row.timestamp,
      isTyping: row.isTyping,
      chatType: row.chatType,
      privateChatUserId: row.privateChatUserId,
      attachments: row.attachments,
      attachmentTypes: row.attachmentTypes,
      attachmentNames: row.attachmentNames,
      originalImageUrl: row.originalImageUrl,
      editPrompt: row.editPrompt,
      user: row.user?.id ? row.user as User : undefined
    }));
  }

  async updateMessage(id: string, updates: Partial<InsertMessage>): Promise<void> {
    await this.db.update(messages)
      .set(updates)
      .where(eq(messages.id, id));
  }

  async updateMessageTyping(userId: string, isTyping: boolean): Promise<void> {
    // Remove existing typing messages for this user
    await this.db.delete(messages).where(and(
      eq(messages.userId, userId),
      eq(messages.isTyping, true)
    ));

    // Add new typing message if typing
    if (isTyping) {
      await this.db.insert(messages).values({
        content: "",
        userId,
        isAI: false,
        isTyping: true,
        chatType: "general",
        privateChatUserId: null,
      });
    }
  }

  async deleteTypingMessages(): Promise<void> {
    await this.db.delete(messages).where(eq(messages.isTyping, true));
  }

  async clearAll(): Promise<void> {
    await this.db.delete(messages);
    await this.db.delete(users);
  }

  async clearMessagesByChatType(chatType: string, userId?: string): Promise<void> {
    if (chatType === "private" && userId) {
      await this.db.delete(messages).where(and(
        eq(messages.chatType, "private"),
        eq(messages.privateChatUserId, userId)
      ));
    } else if (chatType === "general") {
      await this.db.delete(messages).where(eq(messages.chatType, "general"));
    }
  }

  // AI Memory operations for PostgreSQL
  async getMessageCount(chatType: string, userId?: string): Promise<number> {
    let conditions = [eq(messages.isTyping, false)];
    
    if (chatType === "private" && userId) {
      conditions.push(eq(messages.chatType, "private"));
      conditions.push(eq(messages.privateChatUserId, userId));
    } else {
      conditions.push(eq(messages.chatType, "general"));
    }

    const result = await this.db
      .select({ count: sql<number>`count(*)` })
      .from(messages)
      .where(and(...conditions));

    return Number(result[0]?.count || 0);
  }

  async createSummary(insertSummary: InsertSummary): Promise<ConversationSummary> {
    const result = await this.db.insert(conversationSummaries).values({
      ...insertSummary,
      userId: insertSummary.userId || null
    }).returning();
    return result[0];
  }

  async getSummaries(chatType: string, userId?: string, limit: number = 10): Promise<ConversationSummary[]> {
    let conditions = [eq(conversationSummaries.chatType, chatType)];
    
    if (chatType === "private" && userId) {
      conditions.push(eq(conversationSummaries.userId, userId));
    }

    return await this.db
      .select()
      .from(conversationSummaries)
      .where(and(...conditions))
      .orderBy(desc(conversationSummaries.createdAt))
      .limit(limit);
  }

  async getMessagesForSummary(chatType: string, startIndex: number, endIndex: number, userId?: string): Promise<MessageWithUser[]> {
    let baseQuery = this.db
      .select({
        id: messages.id,
        content: messages.content,
        userId: messages.userId,
        isAI: messages.isAI,
        timestamp: messages.timestamp,
        isTyping: messages.isTyping,
        chatType: messages.chatType,
        privateChatUserId: messages.privateChatUserId,
        attachments: messages.attachments,
        attachmentTypes: messages.attachmentTypes,
        attachmentNames: messages.attachmentNames,
        originalImageUrl: messages.originalImageUrl,
        editPrompt: messages.editPrompt,
        user: {
          id: users.id,
          username: users.username,
          displayName: users.displayName,
          role: users.role,
          avatar: users.avatar,
          isOnline: users.isOnline,
          lastSeen: users.lastSeen,
        }
      })
      .from(messages)
      .leftJoin(users, eq(messages.userId, users.id));

    let conditions = [eq(messages.isTyping, false)];

    if (chatType === "private" && userId) {
      conditions.push(eq(messages.chatType, "private"));
      conditions.push(eq(messages.privateChatUserId, userId));
    } else {
      conditions.push(eq(messages.chatType, "general"));
    }

    const result = await baseQuery
      .where(and(...conditions))
      .orderBy(messages.timestamp)
      .offset(startIndex)
      .limit(endIndex - startIndex + 1);

    return result.map(row => ({
      id: row.id,
      content: row.content,
      userId: row.userId,
      isAI: row.isAI,
      timestamp: row.timestamp,
      isTyping: row.isTyping,
      chatType: row.chatType,
      privateChatUserId: row.privateChatUserId,
      attachments: row.attachments,
      attachmentTypes: row.attachmentTypes,
      attachmentNames: row.attachmentNames,
      originalImageUrl: row.originalImageUrl,
      editPrompt: row.editPrompt,
      user: row.user?.id ? row.user as User : undefined
    }));
  }

  async getLastSummaryIndex(chatType: string, userId?: string): Promise<number> {
    const summaries = await this.getSummaries(chatType, userId, 1);
    return summaries.length > 0 ? summaries[0].endMessageIndex : 0;
  }
}

// Use PostgreSQL storage in production or if DATABASE_URL is available
export const storage = process.env.DATABASE_URL 
  ? new PostgresStorage() 
  : new MemStorage();
