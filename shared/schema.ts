import { sql } from "drizzle-orm";
import { pgTable, text, varchar, timestamp, boolean, integer } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod";

export const users = pgTable("chat_users", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  username: text("username").notNull().unique(),
  displayName: text("display_name").notNull(),
  role: text("role").notNull(),
  avatar: text("avatar"),
  isOnline: boolean("is_online").default(false),
  lastSeen: timestamp("last_seen"),
  // User personalization fields
  favoriteStyles: text("favorite_styles").array(),
  communicationStyle: text("communication_style").default("standard"), // formal, casual, standard
  totalInteractions: integer("total_interactions").default(0),
});

export const messages = pgTable("chat_messages", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  content: text("content").notNull(),
  userId: varchar("user_id").references(() => users.id),
  isAI: boolean("is_ai").default(false),
  timestamp: timestamp("timestamp").defaultNow(),
  isTyping: boolean("is_typing").default(false),
  chatType: text("chat_type").default("general"), // "general" or "private"
  privateChatUserId: varchar("private_chat_user_id").references(() => users.id), // For private AI chats
  attachments: text("attachments").array(), // Array of file URLs/paths
  attachmentTypes: text("attachment_types").array(), // Array of file types (image, video, audio, document)
  attachmentNames: text("attachment_names").array(), // Array of original file names
  originalImageUrl: text("original_image_url"), // URL of original image if this is an edited version
  editPrompt: text("edit_prompt"), // The editing prompt used to create this version
});

export const conversationSummaries = pgTable("conversation_summaries", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  chatType: text("chat_type").notNull(), // "general" or "private"
  userId: varchar("user_id").references(() => users.id), // For private chats
  startMessageIndex: integer("start_message_index").notNull(), // Starting message number
  endMessageIndex: integer("end_message_index").notNull(), // Ending message number
  summary: text("summary").notNull(), // AI-generated summary
  messageCount: integer("message_count").notNull(), // Number of messages in this summary
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertUserSchema = createInsertSchema(users).omit({
  id: true,
  lastSeen: true,
  totalInteractions: true, // Auto-managed
}).extend({
  favoriteStyles: z.array(z.string()).optional(),
  communicationStyle: z.enum(["formal", "casual", "standard"]).optional(),
});

export const insertMessageSchema = createInsertSchema(messages).omit({
  id: true,
  timestamp: true,
}).extend({
  attachments: z.array(z.string()).optional(),
  attachmentTypes: z.array(z.string()).optional(),
  attachmentNames: z.array(z.string()).optional(),
  originalImageUrl: z.string().optional(),
  editPrompt: z.string().optional(),
});

export const insertSummarySchema = createInsertSchema(conversationSummaries).omit({
  id: true,
  createdAt: true,
});

export type InsertUser = z.infer<typeof insertUserSchema>;
export type User = typeof users.$inferSelect;
export type InsertMessage = z.infer<typeof insertMessageSchema>;
export type Message = typeof messages.$inferSelect;
export type InsertSummary = z.infer<typeof insertSummarySchema>;
export type ConversationSummary = typeof conversationSummaries.$inferSelect;

export type MessageWithUser = Message & {
  user?: User;
};
