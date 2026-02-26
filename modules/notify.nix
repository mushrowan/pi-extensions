# home-manager module for notify extension
# generates ~/.pi/agent/notify.json and adds the extension package
{
  config,
  lib,
  pkgs,
  ...
}: let
  cfg = config.programs.pi.notify;
  jsonFormat = pkgs.formats.json {};

  cacheWarningSubmodule = lib.types.submodule {
    options = {
      atMinutes = lib.mkOption {
        type = lib.types.number;
        description = "minutes after idle to fire warning";
      };

      message = lib.mkOption {
        type = lib.types.str;
        default = "";
        description = "notification body (empty = auto-generated)";
      };

      urgency = lib.mkOption {
        type = lib.types.enum ["low" "normal" "critical"];
        default = "normal";
        description = "notification urgency level";
      };

      sound = lib.mkOption {
        type = lib.types.nullOr lib.types.path;
        default = null;
        description = "sound to play for this warning";
      };
    };
  };

  mkWarningJson = w:
    {
      inherit (w) atMinutes urgency;
    }
    // lib.optionalAttrs (w.message != "") {inherit (w) message;}
    // lib.optionalAttrs (w.sound != null) {inherit (w) sound;};
in {
  options.programs.pi.notify = {
    enable = lib.mkEnableOption "notify extension (desktop notifications and sounds)";

    package = lib.mkOption {
      type = lib.types.package;
      description = "notify extension package";
    };

    enableNotifications = lib.mkOption {
      type = lib.types.bool;
      default = true;
      description = "send desktop notifications via notify-send";
    };

    enableSound = lib.mkOption {
      type = lib.types.bool;
      default = true;
      description = "play sounds via pw-play";
    };

    debounceMs = lib.mkOption {
      type = lib.types.int;
      default = 1500;
      description = "ms to wait before firing idle notification";
    };

    sounds = {
      agentEnd = lib.mkOption {
        type = lib.types.nullOr lib.types.path;
        default = null;
        description = "sound to play when agent finishes (waiting for input)";
        example = lib.literalExpression ''
          "''${pkgs.yaru-theme}/share/sounds/Yaru/stereo/complete.oga"
        '';
      };

      error = lib.mkOption {
        type = lib.types.nullOr lib.types.path;
        default = null;
        description = "sound to play on tool errors";
        example = lib.literalExpression ''
          "''${pkgs.yaru-theme}/share/sounds/Yaru/stereo/dialog-error.oga"
        '';
      };

      question = lib.mkOption {
        type = lib.types.nullOr lib.types.path;
        default = null;
        description = "sound to play when agent asks a question";
        example = lib.literalExpression ''
          "''${pkgs.yaru-theme}/share/sounds/Yaru/stereo/dialog-question.oga"
        '';
      };
    };

    cacheWarnings = lib.mkOption {
      type = lib.types.listOf cacheWarningSubmodule;
      default = [];
      description = "timed desktop notifications fired after agent goes idle";
      example = lib.literalExpression ''
        [{ atMinutes = 4; message = "1 min until prompt cache is cold"; }]
      '';
    };
  };

  config = lib.mkIf cfg.enable {
    programs.pi.extensionPackages = [cfg.package];

    home.file.".pi/agent/notify.json" = {
      source = jsonFormat.generate "notify.json" ({
          notify = cfg.enableNotifications;
          sound = cfg.enableSound;
          debounceMs = cfg.debounceMs;
          sounds = lib.filterAttrs (_: v: v != null) {
            agent_end = cfg.sounds.agentEnd;
            error = cfg.sounds.error;
            question = cfg.sounds.question;
          };
        }
        // lib.optionalAttrs (cfg.cacheWarnings != []) {
          cacheWarnings = map mkWarningJson cfg.cacheWarnings;
        });
    };
  };
}
