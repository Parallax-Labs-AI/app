use anyhow::{ensure, Context, Result};
use serde_json::{json, Value};

pub fn tools() -> Value {
    json!([
        {"type":"function","function":{
            "name":"search_memory",
            "description":"Search the user's cross-chat memory network. Use this when the user asks about something they told you in a previous conversation, their preferences, personal facts, or anything they've shared before. Returns relevant stored memories.",
            "parameters":{
                "type":"object",
                "properties":{
                    "query":{"type":"string","description":"What to search for in the user's memories (e.g. 'favorite food', 'work projects', 'name')"}
                },
                "required":["query"],
                "additionalProperties":false
            }
        }},
        {"type":"function","function":{
            "name":"list_chats",
            "description":"List the user's recent chat conversations. Use this when the user asks 'what other chats do I have', 'show my past conversations', or wants to see their chat history. Returns chat titles, IDs, and dates.",
            "parameters":{
                "type":"object",
                "properties":{
                    "query":{"type":"string","description":"Optional search term to filter chats by title or content (e.g. 'project', 'weather')"}
                },
                "required":[],
                "additionalProperties":false
            }
        }},
        {"type":"function","function":{
            "name":"get_chat",
            "description":"Get the full message history of a specific conversation. Use this when the user asks what they talked about in a specific chat, or wants to read a past conversation. Provide the chat ID from list_chats.",
            "parameters":{
                "type":"object",
                "properties":{
                    "chat_id":{"type":"string","description":"The chat ID from list_chats output"}
                },
                "required":["chat_id"],
                "additionalProperties":false
            }
        }}
    ])
}

pub fn query(arguments: &str) -> Result<String> {
    let value: Value = serde_json::from_str(arguments)?;
    let q = value["query"]
        .as_str()
        .context("Invalid memory query.")?
        .trim();
    ensure!(
        !q.is_empty() && q.len() <= 200 && !q.chars().any(char::is_control),
        "Query must be a short plain-text search term."
    );
    ensure!(
        value.as_object().is_some_and(|object| object.len() == 1),
        "search_memory only accepts a query."
    );
    Ok(q.into())
}

pub fn list_chats_query(arguments: &str) -> Result<String> {
    let value: Value = serde_json::from_str(arguments)?;
    let q = value["query"].as_str().unwrap_or("").trim();
    ensure!(
        q.len() <= 200 && !q.chars().any(char::is_control),
        "Query must be a short plain-text search term."
    );
    ensure!(
        value.as_object().is_some_and(|object| object.len() <= 1),
        "list_chats only accepts an optional query."
    );
    Ok(q.into())
}

/// List recent chat conversations. Returns titles, IDs, and dates.
pub fn list_chats(db: &crate::db::Database, query: &str) -> Result<String> {
    let chats = db.list(query)?;
    if chats.is_empty() {
        return Ok("No conversations found.".into());
    }
    let mut output = String::from("Your recent conversations:\n");
    for chat in chats.iter().take(20) {
        let date = chrono::DateTime::from_timestamp(chat.updated, 0)
            .map(|dt| dt.format("%Y-%m-%d").to_string())
            .unwrap_or_default();
        output.push_str(&format!("- \"{}\" (id: {}, {})\n", chat.title, chat.id, date));
    }
    Ok(output)
}

pub fn get_chat_query(arguments: &str) -> Result<String> {
    let value: Value = serde_json::from_str(arguments)?;
    let id = value["chat_id"]
        .as_str()
        .context("Invalid chat_id.")?
        .trim();
    ensure!(
        !id.is_empty() && id.len() <= 100 && !id.chars().any(char::is_control),
        "chat_id must be a valid chat ID."
    );
    Ok(id.into())
}

/// Get the full message history of a conversation.
pub fn get_chat(db: &crate::db::Database, chat_id: &str) -> Result<String> {
    let thread = db.thread(chat_id)?;
    let mut output = format!("Conversation: \"{}\"\n\n", thread.conversation.title);
    for msg in &thread.messages {
        let role = if msg.role == "user" { "User" } else { "Assistant" };
        let content = msg.content.chars().take(500).collect::<String>();
        output.push_str(&format!("{role}: {content}\n\n"));
    }
    Ok(output)
}

/// Search the user's stored memories. Returns matching memories as text.
pub fn search(db: &crate::db::Database, query: &str) -> Result<String> {
    let lower = query.to_lowercase();
    let terms: Vec<&str> = lower.split_whitespace().collect();
    let all = db.memories(200)?;

    let mut scored: Vec<(usize, i64, String)> = all
        .into_iter()
        .map(|(id, content, _chat, _created)| {
            let lower_content = content.to_lowercase();
            let score = terms
                .iter()
                .filter(|term| lower_content.contains(**term))
                .count();
            (score, id, content)
        })
        .filter(|(score, _, _)| *score > 0)
        .collect();

    scored.sort_by(|a, b| b.0.cmp(&a.0));

    if scored.is_empty() {
        return Ok("No matching memories found.".into());
    }

    let mut output = String::from("Relevant memories:\n");
    for (_score, _id, content) in scored.iter().take(10) {
        output.push_str(&format!("- {content}\n"));
    }
    Ok(output)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn query_parses_search_term() {
        assert_eq!(query(r#"{"query":"favorite food"}"#).unwrap(), "favorite food");
        assert!(query(r#"{"query":""}"#).is_err());
        assert!(query(r#"{"wrong":"field"}"#).is_err());
    }
}
