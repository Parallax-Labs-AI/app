use anyhow::{ensure, Context, Result};
use serde::{Deserialize, Serialize};
use std::sync::OnceLock;

#[derive(Debug, Serialize, Deserialize)]
pub struct CatalogModel {
    pub id: String,
    pub name: String,
    pub description: String,
    pub repo: String,
    pub revision: Option<String>,
    pub architecture: Option<String>,
    pub context: Option<u32>,
    pub license: Option<String>,
    pub status: Availability,
    #[serde(default)]
    pub reason: String,
    #[serde(default, rename = "deprecationDate")]
    pub deprecation_date: Option<String>,
    #[serde(default, rename = "systemPrompt")]
    pub system_prompt: Option<String>,
    #[serde(default)]
    pub mmproj: Option<Projector>,
    #[serde(default, rename = "projectorRepo")]
    pub projector_repo: Option<String>,
    #[serde(default)]
    pub mlx: Vec<MlxPackage>,
    #[serde(default)]
    pub variants: Vec<Variant>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct MlxPackage {
    #[serde(flatten)]
    pub weights: Variant,
    #[serde(rename = "packageBytes")]
    pub package_bytes: u64,
}

#[derive(Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum Availability {
    Available,
    ComingSoon,
    Incompatible,
    Unavailable,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Variant {
    pub file: String,
    pub quantization: String,
    pub bytes: u64,
    pub sha256: String,
    #[serde(default)]
    pub revision: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Projector {
    pub file: String,
    pub revision: Option<String>,
    pub bytes: Option<u64>,
    pub sha256: Option<String>,
}

impl Projector {
    pub fn bundled_metadata(&self) -> Option<(u64, &str)> {
        self.bytes.zip(self.sha256.as_deref())
    }
}

pub fn catalog() -> &'static [CatalogModel] {
    static MODELS: OnceLock<Vec<CatalogModel>> = OnceLock::new();
    MODELS.get_or_init(|| {
        serde_json::from_str(include_str!("../data/models.json")).expect("valid bundled catalog")
    })
}

pub fn sha_is_valid(hash: &str) -> bool {
    hash.len() == 64
        && hash
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

pub fn variant_id(model: &CatalogModel, variant: &Variant) -> String {
    format!(
        "{}-{}-{}",
        model.id,
        variant.quantization.to_ascii_lowercase(),
        variant.sha256.get(..12).unwrap_or(&variant.sha256)
    )
}

pub fn validate(model: &CatalogModel, variant: &Variant) -> Result<()> {
    ensure!(
        model.status == Availability::Available
            && model
                .architecture
                .as_deref()
                .is_some_and(crate::models::supports_architecture),
        "No compatible GGUF is published for this model."
    );
    let revision = model
        .revision
        .as_deref()
        .context("Missing model revision")?;
    ensure!(
        revision.len() == 40 && revision.bytes().all(|b| b.is_ascii_hexdigit()),
        "Invalid model revision"
    );
    // Ids appear in file names, so dots are fine but must not trail before ".gguf".
    ensure!(
        model.repo.strip_prefix("parallaxlabs/") == Some(model.id.as_str())
            && model
                .id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'.')
            && !model.id.ends_with('.'),
        "Invalid official repository"
    );
    ensure!(
        variant.file.ends_with(".gguf")
            && variant
                .file
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b)),
        "Invalid GGUF filename"
    );
    ensure!(
        variant.bytes > 0 && sha_is_valid(&variant.sha256),
        "Missing verified GGUF size or checksum"
    );
    Ok(())
}

pub fn resolve(id: &str) -> Result<(&'static CatalogModel, &'static Variant)> {
    let (model, variant) = catalog()
        .iter()
        .find_map(|model| {
            model
                .variants
                .iter()
                .find(|variant| variant_id(model, variant) == id)
                .map(|variant| (model, variant))
        })
        .context("This model file is not in the official catalog.")?;
    validate(model, variant)?;
    Ok((model, variant))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn full_26_ggufs_resolve_separately_from_mini() {
        let full = catalog().iter().find(|m| m.id == "parallax-2.6").unwrap();
        assert_eq!(full.context, Some(262_144));
        let projector = full.mmproj.as_ref().unwrap();
        assert_eq!(projector.file, "parallax-2.6.BF16-mmproj.gguf");
        assert_eq!(projector.revision.as_deref(), Some("main"));
        assert!(projector.bundled_metadata().is_none());
        assert_eq!(full.variants.len(), 7);
        for v in &full.variants {
            let (model, file) = resolve(&variant_id(full, v)).unwrap();
            assert_eq!(model.id, "parallax-2.6");
            assert_eq!(file.file, format!("parallax-2.6.{}.gguf", v.quantization));
        }
    }
    #[test]
    fn mini_26_shares_projector_and_keeps_mlx_out_of_gguf_downloads() {
        let old = catalog().iter().find(|m| m.id == "parallax-2.5-mini").unwrap();
        let new = catalog().iter().find(|m| m.id == "parallax-2.6-mini").unwrap();
        assert_eq!(new.projector_repo.as_ref(), Some(&old.repo));
        let projector = new.mmproj.as_ref().unwrap();
        let shared = old.mmproj.as_ref().unwrap();
        assert_eq!(projector.file, shared.file);
        assert_eq!(projector.sha256, shared.sha256);
        assert_eq!(projector.bytes, shared.bytes);
        assert_eq!(new.variants.len(), 7);
        assert_eq!(new.mlx.len(), 3);
        for package in &new.mlx {
            assert!(package.package_bytes > package.weights.bytes);
            assert!(resolve(&variant_id(new, &package.weights)).is_err());
        }
    }
    #[test]
    fn catalog_entries_are_hashed_pinpointed_ggufs() {
        for model in catalog() {
            for variant in &model.variants {
                validate(model, variant).unwrap();
            }
        }
        assert!(resolve("unreleased").is_err());
        let mut model: CatalogModel = serde_json::from_str(r#"{"id":"future","name":"Future","description":"","repo":"parallaxlabs/future","status":"coming_soon"}"#).unwrap();
        model.architecture = Some("qwen35".into());
        assert!(validate(&model, &catalog()[0].variants[0]).is_err());
    }
}
