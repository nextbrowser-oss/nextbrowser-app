import { useState } from "react";
import { faqGroups, type FaqItem } from "./faq";

interface Question {
  id: string;
  afterMessageId?: string;
}

interface Thread {
  key: string;
  questions: Question[];
}

export function useFaqThread(resetKey: string, lastMessageId?: string) {
  const [thread, setThread] = useState<Thread>({ key: resetKey, questions: [] });
  const [suggestionsOpen, setSuggestionsOpen] = useState(false);
  const questions = thread.key === resetKey ? thread.questions : [];
  const items = new Map(faqGroups().flatMap((group) => group.items).map((item) => [item.id, item]));

  const ask = (item: FaqItem) =>
    setThread({ key: resetKey, questions: [...questions, { id: item.id, afterMessageId: lastMessageId }] });

  const answersAfter = (messageId?: string) =>
    questions
      .filter((question) => question.afterMessageId === messageId)
      .flatMap((question) => items.get(question.id) ?? []);

  const toggleSuggestions = () => setSuggestionsOpen((open) => !open);
  const closeSuggestions = () => setSuggestionsOpen(false);

  return { ask, answersAfter, suggestionsOpen, toggleSuggestions, closeSuggestions };
}
