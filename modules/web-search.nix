# home-manager module for web-search extension
# generates ~/.pi/agent/web-search.json and adds the extension package
#
# exa works out of the box with no config. other backends need
# api keys - prefer env vars over nix store for secrets
# (BRAVE_SEARCH_API_KEY, GOOGLE_SEARCH_API_KEY, etc)
{
  config,
  lib,
  pkgs,
  ...
}: let
  cfg = config.programs.pi.web-search;
  jsonFormat = pkgs.formats.json {};

  configJson = lib.filterAttrs (_: v: v != {}) {
    searxng = lib.optionalAttrs (cfg.searxng.baseUrl != null) {
      baseUrl = cfg.searxng.baseUrl;
    };
    brave = lib.optionalAttrs (cfg.brave.apiKey != null) {
      apiKey = cfg.brave.apiKey;
    };
    google = lib.optionalAttrs
      (cfg.google.apiKey != null && cfg.google.cx != null) {
        apiKey = cfg.google.apiKey;
        cx = cfg.google.cx;
      };
  };
in {
  options.programs.pi.web-search = {
    enable = lib.mkEnableOption "web-search extension";

    package = lib.mkOption {
      type = lib.types.package;
      description = "web-search extension package";
    };

    searxng.baseUrl = lib.mkOption {
      type = lib.types.nullOr lib.types.str;
      default = null;
      description = "self-hosted SearXNG instance base URL";
      example = "https://search.example.com";
    };

    brave.apiKey = lib.mkOption {
      type = lib.types.nullOr lib.types.str;
      default = null;
      description = "Brave Search API key (free tier: 2000 queries/month)";
    };

    google = {
      apiKey = lib.mkOption {
        type = lib.types.nullOr lib.types.str;
        default = null;
        description = "Google Programmable Search Engine API key";
      };

      cx = lib.mkOption {
        type = lib.types.nullOr lib.types.str;
        default = null;
        description = "Google Programmable Search Engine ID (cx)";
      };
    };
  };

  config = lib.mkIf cfg.enable {
    programs.pi.extensionPackages = [cfg.package];

    home.file.".pi/agent/web-search.json" = lib.mkIf (configJson != {}) {
      source = jsonFormat.generate "web-search.json" configJson;
    };
  };
}
