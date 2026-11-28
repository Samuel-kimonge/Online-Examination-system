#include <httplib.h>
#include <nlohmann/json.hpp>

#include <algorithm>
#include <cstdlib>
#include <iostream>
#include <regex>
#include <string>
#include <vector>

using json = nlohmann::json;

namespace {

std::string env(const char* name) {
  const char* raw = std::getenv(name);
  return raw == nullptr ? std::string{} : std::string(raw);
}

std::vector<std::string> allowed_origins() {
  const auto configured = env("ALLOWED_ORIGINS");
  const std::string value = configured.empty()
      ? "http://localhost:3000,http://127.0.0.1:3000"
      : configured;
  std::vector<std::string> origins;
  std::size_t start = 0;
  while (start <= value.size()) {
    const auto end = value.find(',', start);
    auto origin = value.substr(start, end == std::string::npos ? end : end - start);
    if (!origin.empty()) origins.push_back(origin);
    if (end == std::string::npos) break;
    start = end + 1;
  }
  return origins;
}

void set_cors(const httplib::Request& req, httplib::Response& res) {
  const auto origin = req.get_header_value("Origin");
  for (const auto& allowed : allowed_origins()) {
    if (origin == allowed) {
      res.set_header("Access-Control-Allow-Origin", origin);
      res.set_header("Vary", "Origin");
      break;
    }
  }
  res.set_header("Access-Control-Allow-Headers", "Authorization, Content-Type");
  res.set_header("Access-Control-Allow-Methods", "GET, POST, PUT, OPTIONS");
  res.set_header("Access-Control-Max-Age", "600");
}

bool valid_uuid(const std::string& value) {
  static const std::regex uuid_pattern(
      "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$");
  return std::regex_match(value, uuid_pattern);
}

bool parse_body(const httplib::Request& req, json& body, httplib::Response& res) {
  try {
    body = json::parse(req.body);
    if (!body.is_object()) {
      res.status = 400;
      res.set_content(R"({"error":"Request body must be a JSON object"})", "application/json");
      return false;
    }
    return true;
  } catch (const json::exception&) {
    res.status = 400;
    res.set_content(R"({"error":"Request body must be a JSON object"})", "application/json");
    return false;
  }
}

std::unique_ptr<httplib::SSLClient> make_supabase_client() {
  const auto url = env("SUPABASE_URL");
  if (url.rfind("https://", 0) != 0) return nullptr;
  auto host_start = std::string("https://").size();
  auto host_end = url.find_first_of("/:", host_start);
  const auto host = url.substr(host_start, host_end == std::string::npos ? host_end : host_end - host_start);
  if (host.empty()) return nullptr;
  auto client = std::make_unique<httplib::SSLClient>(host, 443);
  client->set_connection_timeout(5, 0);
  client->set_read_timeout(10, 0);
  client->set_write_timeout(5, 0);
  return client;
}

void proxy_to_supabase(const httplib::Request& req, httplib::Response& res,
                       const std::string& method, const std::string& path,
                       const std::string& body = {}, const std::string& prefer = {}) {
  const auto anon_key = env("SUPABASE_ANON_KEY");
  const auto authorization = req.get_header_value("Authorization");
  if (authorization.rfind("Bearer ", 0) != 0 || authorization.size() <= 7) {
    res.status = 401;
    res.set_content(R"({"error":"A Supabase access token is required"})", "application/json");
    return;
  }
  auto client = make_supabase_client();
  if (anon_key.empty() || !client) {
    res.status = 503;
    res.set_content(R"({"error":"Supabase server configuration is incomplete"})", "application/json");
    return;
  }

  httplib::Headers headers{
      {"apikey", anon_key},
      {"Authorization", authorization},
      {"Content-Type", "application/json"},
      {"Accept", "application/json"}};
  if (!prefer.empty()) headers.emplace("Prefer", prefer);

  httplib::Result upstream;
  if (method == "GET") upstream = client->Get(path, headers);
  else if (method == "POST") upstream = client->Post(path, headers, body, "application/json");
  else if (method == "PATCH") upstream = client->Patch(path, headers, body, "application/json");
  if (!upstream) {
    res.status = 502;
    res.set_content(R"({"error":"Supabase request failed"})", "application/json");
    return;
  }
  res.status = upstream->status;
  res.set_content(upstream->body, "application/json");
}

}  // namespace

int main() {
  httplib::Server server;
  server.set_payload_max_length(64 * 1024);
  server.set_pre_routing_handler([](const httplib::Request& req, httplib::Response& res) {
    set_cors(req, res);
    if (req.method == "OPTIONS") {
      res.status = 204;
      return httplib::Server::HandlerResponse::Handled;
    }
    return httplib::Server::HandlerResponse::Unhandled;
  });

  server.Get("/health", [](const httplib::Request&, httplib::Response& res) {
    res.set_content(R"({"status":"ok","service":"examos-api"})", "application/json");
  });

  server.Get("/api/exams", [](const httplib::Request& req, httplib::Response& res) {
    proxy_to_supabase(req, res, "GET",
        "/rest/v1/exams?select=id,title,course_code,starts_at,ends_at,duration_minutes&is_published=eq.true&order=starts_at.asc");
  });

  server.Post("/api/sessions", [](const httplib::Request& req, httplib::Response& res) {
    json body;
    if (!parse_body(req, body, res)) return;
    if (!body.contains("exam_id") || !body["exam_id"].is_string() || !valid_uuid(body["exam_id"])) {
      res.status = 400;
      res.set_content(R"({"error":"exam_id must be a UUID"})", "application/json");
      return;
    }
    proxy_to_supabase(req, res, "POST", "/rest/v1/rpc/start_exam_session",
                      json{{"p_exam_id", body["exam_id"]}}.dump());
  });

  const std::string questions_route = R"(/api/sessions/([0-9a-fA-F-]+)/questions)";
  server.Get(questions_route, [](const httplib::Request& req, httplib::Response& res) {
    static const std::regex route("^/api/sessions/([0-9a-fA-F-]+)/questions$");
    std::smatch match;
    if (!std::regex_match(req.path, match, route) || !valid_uuid(match[1].str())) {
      res.status = 400;
      res.set_content(R"({"error":"Session ID must be a UUID"})", "application/json");
      return;
    }
    proxy_to_supabase(req, res, "GET",
        "/rest/v1/exam_session_questions?select=session_id,question_id,position,prompt,options,points,response&session_id=eq." + match[1].str() + "&order=position.asc");
  });

  const std::string answer_route = R"(/api/sessions/([0-9a-fA-F-]+)/answers/([0-9a-fA-F-]+))";
  server.Put(answer_route, [](const httplib::Request& req, httplib::Response& res) {
    static const std::regex route("^/api/sessions/([0-9a-fA-F-]+)/answers/([0-9a-fA-F-]+)$");
    std::smatch match;
    if (!std::regex_match(req.path, match, route) ||
        !valid_uuid(match[1].str()) || !valid_uuid(match[2].str())) {
      res.status = 400;
      res.set_content(R"({"error":"Session and question IDs must be UUIDs"})", "application/json");
      return;
    }
    json body;
    if (!parse_body(req, body, res)) return;
    if (!body.contains("response") || body["response"].is_discarded() || body["response"].is_null()) {
      res.status = 400;
      res.set_content(R"({"error":"response is required"})", "application/json");
      return;
    }
    const auto payload = json{
        {"session_id", match[1].str()},
        {"question_id", match[2].str()},
        {"response", body["response"]}}.dump();
    proxy_to_supabase(req, res, "POST",
        "/rest/v1/exam_answers?on_conflict=session_id,question_id", payload,
        "resolution=merge-duplicates,return=representation");
  });

  const std::string submit_route = R"(/api/sessions/([0-9a-fA-F-]+)/submit)";
  server.Post(submit_route, [](const httplib::Request& req, httplib::Response& res) {
    static const std::regex route("^/api/sessions/([0-9a-fA-F-]+)/submit$");
    std::smatch match;
    if (!std::regex_match(req.path, match, route) || !valid_uuid(match[1].str())) {
      res.status = 400;
      res.set_content(R"({"error":"Session ID must be a UUID"})", "application/json");
      return;
    }
    proxy_to_supabase(req, res, "POST", "/rest/v1/rpc/submit_exam_session",
                      json{{"p_session_id", match[1].str()}}.dump());
  });

  const std::string receipt_route = R"(/api/sessions/([0-9a-fA-F-]+)/receipt)";
  server.Get(receipt_route, [](const httplib::Request& req, httplib::Response& res) {
    static const std::regex route("^/api/sessions/([0-9a-fA-F-]+)/receipt$");
    std::smatch match;
    if (!std::regex_match(req.path, match, route) || !valid_uuid(match[1].str())) {
      res.status = 400;
      res.set_content(R"({"error":"Session ID must be a UUID"})", "application/json");
      return;
    }
    proxy_to_supabase(req, res, "GET",
        "/rest/v1/submissions?select=id,session_id,receipt_hash,submitted_at&session_id=eq." + match[1].str());
  });

  server.Get("/api/proctor/sessions", [](const httplib::Request& req, httplib::Response& res) {
    proxy_to_supabase(req, res, "GET",
        "/rest/v1/proctor_session_overview?select=session_id,exam_id,student_id,display_name,status,started_at,submitted_at,answered_count");
  });

  server.Post("/api/proctor/events", [](const httplib::Request& req, httplib::Response& res) {
    json body;
    if (!parse_body(req, body, res)) return;
    const std::vector<std::string> types{
        "warning", "freeze", "resume", "focus_ping", "tab_blur", "identity_check", "note"};
    if (!body.contains("session_id") || !body["session_id"].is_string() ||
        !valid_uuid(body["session_id"]) || !body.contains("event_type") ||
        !body["event_type"].is_string() ||
        std::find(types.begin(), types.end(), body["event_type"].get<std::string>()) == types.end()) {
      res.status = 400;
      res.set_content(R"({"error":"Valid session_id and event_type are required"})", "application/json");
      return;
    }
    const auto details = body.value("details", json::object());
    if (!details.is_object()) {
      res.status = 400;
      res.set_content(R"({"error":"details must be an object"})", "application/json");
      return;
    }
    proxy_to_supabase(req, res, "POST", "/rest/v1/proctor_events",
        json{{"session_id", body["session_id"]}, {"event_type", body["event_type"]},
             {"details", details}}.dump(), "return=representation");
  });

  const auto port_value = env("PORT");
  const int port = port_value.empty() ? 8080 : std::stoi(port_value);
  std::cout << "ExamOS API listening on port " << port << std::endl;
  if (!server.listen("0.0.0.0", port)) {
    std::cerr << "Unable to bind API listener" << std::endl;
    return 1;
  }
  return 0;
}