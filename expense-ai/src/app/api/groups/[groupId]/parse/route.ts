import { NextResponse } from "next/server";
import { getAuthSession } from "@/lib/session";
import prisma from "@/lib/prisma";
import { callAI } from "@/lib/ai-client";
import { errorResponse, invalidBody, readJsonObject } from "@/lib/http";
import { isRateLimited, rateLimitRetryAfter } from "@/lib/rate-limit";
import { findUserByEmailWithSelect } from "@/lib/users";

// One expense per message; the cap also bounds the regex fallback, which backtracks quadratically.
const MAX_MESSAGE_LENGTH = 1000;

type GroupMemberRecord = {
  userId: string;
  user: {
    name: string | null;
    email: string;
  };
};

type MemberAlias = {
  userId: string;
  aliases: string[];
};

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeText(value: string) {
  return value
    .toLowerCase()
    .replace(/[,:]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function buildMemberAliases(members: GroupMemberRecord[], currentUserId?: string) {
  return members.map((member) => {
    const aliases = new Set<string>();
    const name = member.user.name?.trim();

    if (name) {
      aliases.add(name.toLowerCase());
      for (const part of name.toLowerCase().split(/\s+/).filter(Boolean)) {
        aliases.add(part);
      }
    }

    const emailLocal = member.user.email.split("@")[0]?.toLowerCase();
    if (emailLocal) {
      aliases.add(emailLocal);
    }

    if (member.userId === currentUserId) {
      aliases.add("me");
      aliases.add("myself");
      aliases.add("i");
    }

    return {
      userId: member.userId,
      aliases: Array.from(aliases).sort((a, b) => b.length - a.length),
    };
  });
}

function findMemberInText(text: string, members: MemberAlias[]) {
  const normalized = normalizeText(text);

  for (const member of members) {
    for (const alias of member.aliases) {
      const regex = new RegExp(`(^|\\s)${escapeRegExp(alias)}(?=\\s|$)`, "i");
      if (regex.test(normalized)) {
        return member;
      }
    }
  }

  return null;
}

function collectMembersInText(text: string, members: MemberAlias[]) {
  const normalized = normalizeText(text);
  const found = new Map<string, MemberAlias>();

  for (const member of members) {
    for (const alias of member.aliases) {
      const regex = new RegExp(`(^|\\s)${escapeRegExp(alias)}(?=\\s|$)`, "i");
      if (regex.test(normalized)) {
        found.set(member.userId, member);
        break;
      }
    }
  }

  return Array.from(found.values());
}

function extractAmount(message: string) {
  return message.match(/(?:rs\.?|₹|\$)?\s*(\d+(?:\.\d{1,2})?)/i);
}

function extractPayer(message: string, members: MemberAlias[], fallbackUserId?: string) {
  const normalized = normalizeText(message);

  const paidByPhrase = normalized.match(/\bpaid by\s+(.+?)(?=\b(?:split|between|among|with|for|on|amount|total)\b|$)/i);
  if (paidByPhrase?.[1]) {
    const payer = findMemberInText(paidByPhrase[1], members);
    if (payer) {
      return payer.userId;
    }
  }

  for (const member of members) {
    for (const alias of member.aliases) {
      const aliasPaidPattern = new RegExp(`(^|\\s)${escapeRegExp(alias)}\\s+paid\\b`, "i");
      if (aliasPaidPattern.test(normalized)) {
        return member.userId;
      }
    }
  }

  return fallbackUserId;
}

function extractCustomSplits(message: string, members: MemberAlias[]) {
  const normalized = normalizeText(message);
  const matches = new Map<string, number>();

  for (const member of members) {
    for (const alias of member.aliases) {
      const escapedAlias = escapeRegExp(alias);
      const patterns = [
        new RegExp(`(\\d+(?:\\.\\d{1,2})?)\\s*(?:to|for)\\s+${escapedAlias}(?=\\s|$)`, "i"),
        new RegExp(`${escapedAlias}(?=\\s|$)\\s*(?:for|gets|owes|:)\\s*(\\d+(?:\\.\\d{1,2})?)`, "i"),
        new RegExp(`${escapedAlias}(?=\\s|$)\\s+(\\d+(?:\\.\\d{1,2})?)`, "i"),
      ];

      for (const pattern of patterns) {
        const match = normalized.match(pattern);
        if (match?.[1]) {
          matches.set(member.userId, parseFloat(match[1]));
          break;
        }
      }

      if (matches.has(member.userId)) {
        break;
      }
    }
  }

  return matches;
}

function extractEqualSplitMembers(message: string, members: MemberAlias[]) {
  const normalized = normalizeText(message);
  const segmentMatch =
    normalized.match(/\b(?:split(?: equally)?|equally split)\s+(?:between|among|with)?\s*(.+?)(?=\b(?:for|on|paid by|amount|total)\b|$)/i) ||
    normalized.match(/\b(?:between|among|with)\s+(.+?)(?=\b(?:for|on|paid by|amount|total)\b|$)/i);

  if (!segmentMatch?.[1]) {
    return [];
  }

  return collectMembersInText(segmentMatch[1], members);
}

function extractDescription(message: string, amountMatch: RegExpMatchArray, members: MemberAlias[]) {
  const normalized = normalizeText(message);

  const tailDescription = normalized.match(/\b(?:for|on)\s+([a-z][a-z\s]+)$/i);
  if (tailDescription?.[1]) {
    const candidate = tailDescription[1].trim();
    if (collectMembersInText(candidate, members).length === 0) {
      return candidate.charAt(0).toUpperCase() + candidate.slice(1);
    }
  }

  const middleDescription = normalized.match(/\b(?:for|on)\s+(.+?)(?=\b(?:split|between|among|with|paid by|amount|total)\b|$)/i);
  if (middleDescription?.[1]) {
    const candidate = middleDescription[1].trim();
    if (collectMembersInText(candidate, members).length === 0) {
      return candidate.charAt(0).toUpperCase() + candidate.slice(1);
    }
  }

  const cleaned = normalized
    .replace(amountMatch[0], "")
    .replace(/\b(?:paid by|paid|split|between|among|with|equally|for|on|to)\b/gi, "")
    .replace(/\s+/g, " ")
    .trim();

  return cleaned ? cleaned.charAt(0).toUpperCase() + cleaned.slice(1) : "Expense";
}

type ParsedSuggestion = {
  amount: number;
  description: string;
  paidByUserId: string;
  splitMode: "equal" | "custom";
  activeSplitMembers: string[];
  customSplits: Record<string, number>;
};

function stripMarkdown(text: string): string {
  return text.replace(/```(?:json)?\s*/g, "").replace(/```/g, "").trim();
}

async function parseWithAI(
  message: string,
  members: GroupMemberRecord[],
  sessionUserId: string
): Promise<ParsedSuggestion | null> {
  try {
    // The AI only ever sees opaque per-request handles, never userIds or email local parts.
    const handles = members.map((_, index) => `m${index + 1}`);
    const userIdByHandle = new Map(members.map((m, index) => [handles[index], m.userId]));
    const resolve = (handle: unknown) => (typeof handle === "string" ? userIdByHandle.get(handle) : undefined);
    const callerHandle = handles[members.findIndex((m) => m.userId === sessionUserId)];

    const memberList = members
      .map((m, index) => {
        const name = m.user.name?.trim() || "Unnamed member";
        const tag = m.userId === sessionUserId ? " (you/me)" : "";
        return `  ${JSON.stringify(name)}${tag} → id:${handles[index]}`;
      })
      .join("\n");

    const prompt = `Parse this group expense and return ONLY a raw JSON object.

Members:
${memberList}

Message: ${JSON.stringify(message)}

Return this exact JSON shape:
{
  "amount": <rupees as number, convert words like "two hundred" → 200>,
  "description": <short string>,
  "paidByUserId": "<id from list above, use current user id if unclear>",
  "splitMode": "equal" or "custom",
  "activeSplitMembers": ["<ids from list>"],
  "customSplits": {"<id>": <amount>}
}

Current user id: "${callerHandle}"
If no split is specified, set activeSplitMembers to all ids: ${JSON.stringify(handles)}
For equal split, set customSplits to {}.`;

    const raw = await callAI(prompt);
    const cleaned = stripMarkdown(raw);
    const parsed = JSON.parse(cleaned);

    if (typeof parsed.amount !== "number" || parsed.amount <= 0) return null;
    if (typeof parsed.description !== "string") return null;
    if (!Array.isArray(parsed.activeSplitMembers)) return null;

    const allIds = members.map((m) => m.userId);
    const paidByUserId = resolve(parsed.paidByUserId) ?? sessionUserId;
    const activeSplitMembers = (parsed.activeSplitMembers as unknown[])
      .map(resolve)
      .filter((id): id is string => id !== undefined);
    const splitMode: "equal" | "custom" = parsed.splitMode === "custom" ? "custom" : "equal";
    const customSplits: Record<string, number> = {};

    if (splitMode === "custom" && typeof parsed.customSplits === "object" && parsed.customSplits !== null) {
      for (const [handle, amt] of Object.entries(parsed.customSplits)) {
        const id = resolve(handle);
        if (id && typeof amt === "number") {
          customSplits[id] = amt;
        }
      }
    }

    return {
      amount: parsed.amount,
      description: parsed.description.trim() || "Expense",
      paidByUserId,
      splitMode,
      activeSplitMembers: activeSplitMembers.length > 0 ? activeSplitMembers : allIds,
      customSplits,
    };
  } catch {
    return null;
  }
}

export async function POST(
  req: Request,
  { params }: { params: Promise<{ groupId: string }> }
) {
  try {
    const session = await getAuthSession();

    if (!session?.user?.email || !session.user.id) {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }

    const body = await readJsonObject(req);
    if (!body) return invalidBody();

    const message = typeof body.message === "string" ? body.message.trim() : "";

    if (!message) {
      return NextResponse.json({ message: "Message is required" }, { status: 400 });
    }

    if (message.length > MAX_MESSAGE_LENGTH) {
      return NextResponse.json(
        { message: `Message is too long (max ${MAX_MESSAGE_LENGTH} characters)` },
        { status: 400 }
      );
    }

    // Shared with /api/personal/parse and keyed by user id, so no email lands in a Redis key.
    // Fails open when Redis is down; Gemini's own quota is the backstop.
    if (await isRateLimited(`ai-parse:${session.user.id}`, 20, 60)) {
      return NextResponse.json(
        { message: "Too many requests. Please wait a minute and try again.", code: "rate_limited" },
        { status: 429, headers: { "Retry-After": "60" } }
      );
    }

    // Checked only after the minute bucket passes, so rejected retries never burn the daily budget.
    const dayRetryAfter = await rateLimitRetryAfter(`ai-parse-day:${session.user.id}`, 300, 86400);
    if (dayRetryAfter !== null) {
      return NextResponse.json(
        { message: "Daily limit reached. Please try again later.", code: "daily_limit" },
        { status: 429, headers: { "Retry-After": String(dayRetryAfter) } }
      );
    }

    const { groupId } = await params;

    const user = await findUserByEmailWithSelect(session.user.email, { id: true });
    if (!user) {
      return NextResponse.json({ message: "User not found" }, { status: 404 });
    }

    // An unknown group and the virtual "solo-transactions" group have no rows, so both get this 403.
    const members: GroupMemberRecord[] = await prisma.groupMember.findMany({
      where: { groupId },
      select: { userId: true, user: { select: { name: true, email: true } } },
    });

    if (!members.some((member) => member.userId === user.id)) {
      return NextResponse.json({ message: "You are not a member of this group" }, { status: 403 });
    }

    const aiSuggestion = await parseWithAI(message, members, user.id);
    if (aiSuggestion) {
      return NextResponse.json({ suggestion: aiSuggestion });
    }

    const normalizedMessage = normalizeText(message);
    const amountMatch = extractAmount(normalizedMessage);

    // "0 for dinner" matches the amount pattern, so the value itself must also be positive.
    if (!amountMatch?.[1] || !(parseFloat(amountMatch[1]) > 0)) {
      return NextResponse.json(
        { message: "Could not detect an amount. Please include a number, like 'paid 500 for dinner'." },
        { status: 400 }
      );
    }

    const amount = parseFloat(amountMatch[1]);
    const memberAliases = buildMemberAliases(members, user.id);
    const paidByUserId = extractPayer(normalizedMessage, memberAliases, user.id);
    const customSplitMatches = extractCustomSplits(normalizedMessage, memberAliases);
    const equalSplitMembers = extractEqualSplitMembers(normalizedMessage, memberAliases);
    const description = extractDescription(normalizedMessage, amountMatch, memberAliases);

    let splitMode: "equal" | "custom" = "equal";
    let activeSplitMembers = members.map((member) => member.userId);
    let customSplits: Record<string, number> = {};

    if (customSplitMatches.size > 0) {
      splitMode = "custom";
      activeSplitMembers = Array.from(customSplitMatches.keys());
      customSplits = Object.fromEntries(customSplitMatches.entries());
    } else if (equalSplitMembers.length > 0) {
      splitMode = "equal";
      activeSplitMembers = equalSplitMembers.map((member) => member.userId);
    }

    return NextResponse.json({
      suggestion: {
        amount,
        description,
        paidByUserId,
        splitMode,
        activeSplitMembers,
        customSplits,
      },
    });
  } catch (error) {
    return errorResponse("Group parse error:", error);
  }
}
