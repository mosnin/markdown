"use client";

import { useEffect, useRef } from "react";
import * as Y from "yjs";
import { SupabaseYjsProvider } from "./supabase_yjs_provider";
import type { SupabaseClient } from "@supabase/supabase-js";
import { useSupabaseBrowserClient } from "@/lib/supabase/browser_context";

export interface NoteYjsDoc {
  yDoc: Y.Doc;
  yText: Y.Text;
  provider: SupabaseYjsProvider;
}

function createDoc(supabase: SupabaseClient, noteId: string, initialContent: string): NoteYjsDoc {
  const yDoc = new Y.Doc();
  const yText = yDoc.getText("content");

  if (yText.toString() === "" && initialContent !== "") {
    yDoc.transact(() => {
      yText.insert(0, initialContent);
    });
  }

  const provider = new SupabaseYjsProvider(supabase, noteId, yDoc);
  provider.connect();

  return { yDoc, yText, provider };
}

export function useNoteYjsDoc(
  noteId: string,
  initialContent: string
): NoteYjsDoc {
  const supabase = useSupabaseBrowserClient();
  const docRef = useRef<NoteYjsDoc | null>(null);

  // Initialize synchronously on first render (browser only)
  if (docRef.current === null && typeof window !== "undefined") {
    docRef.current = createDoc(supabase, noteId, initialContent);
  }

  useEffect(() => {
    // noteId changed — tear down old doc, create new one
    if (docRef.current) {
      docRef.current.provider.disconnect();
      docRef.current.yDoc.destroy();
    }
    docRef.current = createDoc(supabase, noteId, initialContent);

    return () => {
      docRef.current?.provider.disconnect();
      docRef.current?.yDoc.destroy();
    };
  }, [supabase, noteId]); // initialContent is deliberately left out: it is the snapshot at mount time

  return docRef.current!;
}
