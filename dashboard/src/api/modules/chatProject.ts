import { request } from "../request";

/** A user-scoped conversation group (global across agents/teams). */
export interface ChatProject {
  project_id: string;
  name: string;
  description: string;
  color: string;
  created_at: number;
  updated_at: number;
  thread_count: number;
}

export interface ChatProjectList {
  projects: ChatProject[];
  ungrouped_count: number;
}

export interface ChatProjectMutationResult {
  project_id: string;
  name: string;
  description: string;
  color: string;
  created_at: number;
  updated_at: number;
  thread_count: number;
}

export interface ChatProjectDeleteResult {
  deleted: boolean;
  project_id: string;
  unlinked_threads: number;
}

export const chatProjectApi = {
  list: () => request<ChatProjectList>("/chat-projects"),

  create: (body: {
    name: string;
    description?: string;
    color?: string;
  }) =>
    request<ChatProjectMutationResult>("/chat-projects", {
      method: "POST",
      body: JSON.stringify(body),
    }),

  update: (projectId: string, body: {
    name?: string;
    description?: string;
    color?: string;
  }) =>
    request<ChatProjectMutationResult>(
      `/chat-projects/${encodeURIComponent(projectId)}`,
      { method: "PATCH", body: JSON.stringify(body) },
    ),

  remove: (projectId: string) =>
    request<ChatProjectDeleteResult>(
      `/chat-projects/${encodeURIComponent(projectId)}`,
      { method: "DELETE" },
    ),

  assignThread: (projectId: string, threadId: string) =>
    request<{ thread_id: string; project_id: string }>(
      `/chat-projects/${encodeURIComponent(projectId)}/threads`,
      { method: "POST", body: JSON.stringify({ thread_id: threadId }) },
    ),

  unassignThread: (projectId: string, threadId: string) =>
    request<{ thread_id: string; project_id: null }>(
      `/chat-projects/${encodeURIComponent(projectId)}/threads/${encodeURIComponent(threadId)}`,
      { method: "DELETE" },
    ),
};
