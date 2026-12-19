use anyhow::{ensure, Context, Result};
use reqwest::Client;
use serde_json::{json, Value};

pub fn tools() -> Value {
    json!([{"type":"function","function":{
        "name":"get_weather",
        "description":"Get current weather for any city or location worldwide. Free, no API key required. Use this when the user asks about weather, temperature, or conditions.",
        "parameters":{
            "type":"object",
            "properties":{
                "location":{"type":"string","description":"City name or location (e.g. 'London', 'New York', 'Tokyo')"}
            },
            "required":["location"],
            "additionalProperties":false
        }
    }}])
}

pub fn query(arguments: &str) -> Result<String> {
    let value: Value = serde_json::from_str(arguments)?;
    let location = value["location"]
        .as_str()
        .context("Invalid weather location.")?
        .trim();
    ensure!(
        !location.is_empty() && location.len() <= 100 && !location.chars().any(char::is_control),
        "Location must be a short plain-text city name."
    );
    ensure!(
        value.as_object().is_some_and(|object| object.len() == 1),
        "Weather only accepts a location."
    );
    Ok(location.into())
}

/// Fetch current weather from wttr.in (free, no API key required).
/// Returns a human-readable weather summary.
pub async fn fetch(client: &Client, location: &str) -> Result<String> {
    // URL-encode the location for the query string
    let encoded: String = location
        .chars()
        .map(|c| if c.is_alphanumeric() || c == ' ' || c == '-' || c == ',' {
            c
        } else {
            ' '
        })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join("%20");

    let url = format!("https://wttr.in/{}?format=j1", encoded);
    let response: Value = client
        .get(&url)
        .timeout(std::time::Duration::from_secs(15))
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;

    let current = &response["current_condition"][0];
    let temp_c = current["temp_C"].as_str().unwrap_or("?");
    let temp_f = current["temp_F"].as_str().unwrap_or("?");
    let condition = current["weatherDesc"][0]["value"].as_str().unwrap_or("Unknown");
    let feels_like = current["FeelsLikeC"].as_str().unwrap_or("?");
    let humidity = current["humidity"].as_str().unwrap_or("?");
    let wind_speed = current["windspeedKmph"].as_str().unwrap_or("?");
    let wind_dir = current["winddir16Point"].as_str().unwrap_or("?");
    let pressure = current["pressure"].as_str().unwrap_or("?");
    let visibility = current["visibility"].as_str().unwrap_or("?");
    let uv_index = current["uvIndex"].as_str().unwrap_or("?");

    let location_name = response["nearest_area"][0]["areaName"][0]["value"]
        .as_str()
        .unwrap_or(location);
    let country = response["nearest_area"][0]["country"][0]["value"]
        .as_str()
        .unwrap_or("");

    let mut output = format!(
        "Weather for {location_name}{}:\n\
         Condition: {condition}\n\
         Temperature: {temp_c}°C ({temp_f}°F), feels like {feels_like}°C\n\
         Humidity: {humidity}%\n\
         Wind: {wind_speed} km/h {wind_dir}\n\
         Pressure: {pressure} hPa, Visibility: {visibility} km, UV index: {uv_index}",
        if country.is_empty() { String::new() } else { format!(", {country}") }
    );

    // Add forecast for today and tomorrow
    if let Some(forecast) = response["weather"].as_array() {
        for (i, day) in forecast.iter().take(2).enumerate() {
            let date = day["date"].as_str().unwrap_or("?");
            let max_temp = day["maxtempC"].as_str().unwrap_or("?");
            let min_temp = day["mintempC"].as_str().unwrap_or("?");
            let desc = day["hourly"][0]["weatherDesc"][0]["value"]
                .as_str()
                .unwrap_or("?");
            let label = if i == 0 { "Today" } else { "Tomorrow" };
            output.push_str(&format!(
                "\n{label} ({date}): {desc}, {min_temp}°C to {max_temp}°C"
            ));
        }
    }

    Ok(output)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn query_parses_location() {
        assert_eq!(query(r#"{"location":"London"}"#).unwrap(), "London");
        assert!(query(r#"{"location":""}"#).is_err());
        assert!(query(r#"{"location":""}"#).is_err());
        assert!(query(r#"{"wrong":"field"}"#).is_err());
    }
}
