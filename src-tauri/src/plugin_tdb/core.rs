use super::*;
use std::time::Duration;
use triviumdb::{
    graph::budget::BudgetExhaustionPolicy, index::text::TextIndexDocument, storage::wal::SyncMode,
    ReachabilityConfig, ReachabilityDirection,
};

pub(super) fn is_read(op: &str) -> bool {
    search::OPERATIONS.contains(&op)
        || matches!(
            op,
            "prepare"
                | "query"
                | "get"
                | "getPayload"
                | "contains"
                | "allNodeIds"
                | "nodeCount"
                | "dim"
                | "getEdge"
                | "getEdges"
                | "getIncomingEdges"
                | "neighbors"
                | "reachable"
                | "reachableDetailed"
                | "querySubgraph"
                | "shortestPath"
                | "shortestPathBidirectional"
                | "shortestPathDetailed"
                | "leidenCluster"
                | "graphStats"
                | "validateGraph"
                | "indexedLookup"
                | "substringLookup"
                | "listUniqueIndexes"
                | "indexInfo"
                | "storageInfo"
                | "resourceStats"
                | "instanceStats"
                | "indexMemoryStats"
                | "payloadMemoryStats"
                | "storageWriteStats"
                | "estimatedMemory"
                | "shutdownStatus"
                | "verifySnapshot"
                | "listSnapshots"
                | "quiverStatus"
                | "walStats"
                | "edgePage"
                | "validateDeleteSet"
        )
}
pub(super) fn parse_id(s: &str) -> Result<u64> {
    let id = s
        .parse::<u64>()
        .map_err(|_| invalid("节点 ID 必须是无符号十进制整数"))?;
    if id.to_string() != s {
        return Err(invalid("节点 ID 必须使用规范十进制表示"));
    }
    Ok(id)
}
fn id(v: &Value) -> Result<u64> {
    match v {
        Value::String(s) => parse_id(s),
        Value::Number(n) => n.as_u64().ok_or_else(|| invalid("节点 ID 无效")),
        _ => Err(invalid("缺少节点 ID")),
    }
}
pub(super) fn id_list(v: &Value) -> Result<Vec<u64>> {
    v.as_array()
        .ok_or_else(|| invalid("节点列表无效"))?
        .iter()
        .map(id)
        .collect()
}
fn reach_config(cmd: &Value) -> Result<ReachabilityConfig> {
    let mut c = ReachabilityConfig::default();
    if let Some(v) = cmd.get("config") {
        for (key, _) in v.as_object().ok_or_else(|| invalid("遍历配置无效"))? {
            match key.as_str() {
                "minDepth" => c.min_depth = field(v, key)?,
                "maxDepth" => c.max_depth = field(v, key)?,
                "labels" => c.labels = field(v, key)?,
                "maxVisitedNodes" => c.max_visited_nodes = field(v, key)?,
                "maxResults" => c.max_results = field(v, key)?,
                "maxEdges" => c.max_edges = field(v, key)?,
                "maxFrontierSize" => c.max_frontier_size = field(v, key)?,
                "direction" => {
                    c.direction = match v[key].as_str() {
                        Some("incoming") => ReachabilityDirection::Incoming,
                        Some("outgoing") => ReachabilityDirection::Outgoing,
                        Some("both") => ReachabilityDirection::Both,
                        _ => return Err(invalid("无效的遍历方向")),
                    }
                }
                "exhaustionPolicy" => {
                    c.exhaustion_policy = match v[key].as_str() {
                        Some("partial") => BudgetExhaustionPolicy::Partial,
                        Some("error") => BudgetExhaustionPolicy::Error,
                        _ => return Err(invalid("无效的遍历预算策略")),
                    }
                }
                _ => return Err(invalid(format!("未知的遍历参数 {key}"))),
            }
        }
    }
    Ok(c)
}
fn reach_result(out: triviumdb::ReachabilityOutput) -> Value {
    let results=out.results.into_iter().map(|r|{
        let steps=r.steps.into_iter().map(|s|json!({"from":s.from.to_string(),"to":s.to.to_string(),"edge_source":s.edge_source.to_string(),"edge_target":s.edge_target.to_string(),"label":s.label,"weight":s.weight,"metadata":s.metadata})).collect::<Vec<_>>();
        json!({"source_id":r.source_id.to_string(),"target_id":r.target_id.to_string(),"depth":r.depth,"path":ids(r.path),"steps":steps})
    }).collect::<Vec<_>>();
    json!({"results":results,"visited_nodes":out.visited_nodes,"traversed_edges":out.traversed_edges,"peak_frontier_size":out.peak_frontier_size,"depth_reached":out.depth_reached,"truncated":out.truncated})
}
pub(super) fn execute<T: VectorType + Serialize + DeserializeOwned>(
    db: &mut Database<T>,
    op: &str,
    c: &Value,
) -> Result<Value> {
    let node = || id(&c["id"]);
    let src = || id(&c["source"]);
    let dst = || id(&c["target"]);
    let label = || field::<String>(c, "label");
    let vec = || search::vector::<T>(&c["vector"]);
    let text = || field::<String>(c, "text");
    let null = Value::Null;
    let result = match op {
        "insert" => json!(db.insert(&vec()?, field(c, "payload")?)?.to_string()),
        "insertWithId" => {
            db.insert_with_id(node()?, &vec()?, field(c, "payload")?)?;
            null
        }
        "upsertWithId" => {
            db.upsert_with_id(node()?, &vec()?, field(c, "payload")?)?;
            null
        }
        "commitTransaction" => {
            let mut tx = triviumdb::database::TxBuilder::new();
            for row in c["operations"].as_array().ok_or_else(|| invalid("缺少事务操作列表"))? {
                let node = || id(&row["id"]);
                let src = || id(&row["source"]);
                let dst = || id(&row["target"]);
                match row["op"].as_str() {
                    Some("insert") => {
                        let components = search::vector(&row["vector"])?;
                        let payload = field(row, "payload")?;
                        if let Some(n) = row.get("id") {
                            tx.insert_with_id(id(n)?, &components, payload)
                        } else {
                            tx.insert(&components, payload)
                        }
                    }
                    Some("updatePayload") => tx.update_payload(node()?, field(row, "payload")?),
                    Some("updateVector") => tx.update_vector(node()?, &search::vector(&row["vector"])?),
                    Some("delete") => tx.delete(node()?),
                    Some("link") => tx.link(src()?, dst()?, &field::<String>(row, "label")?, field(row, "weight")?),
                    Some("upsertEdge") => tx.upsert_edge(src()?, dst()?, &field::<String>(row, "label")?, field(row, "weight")?, row["metadata"].clone()),
                    Some("linkFromInsert") => tx.upsert_edge_from_insert(
                        field(row, "insertIndex")?,
                        dst()?,
                        &field::<String>(row, "label")?,
                        field(row, "weight")?,
                        row["metadata"].clone(),
                    ),
                    Some("unlink") => {
                        if let Some(label) = opt::<String>(row, "label")? {
                            tx.unlink_label(src()?, dst()?, &label)
                        } else {
                            tx.unlink(src()?, dst()?)
                        }
                    }
                    Some("putNamedGraph") => {
                        tx.put_named_graph(field(row, "graph")?, opt::<String>(row, "expectedRevision")?.as_deref())?;
                    }
                    Some("deleteNamedGraph") => tx.delete_named_graph(&field::<String>(row, "graphId")?, &field::<String>(row, "expectedRevision")?),
                    _ => return Err(invalid("未知的事务操作")),
                }
            }
            json!(ids(db.commit_tx(tx)?))
        }
        "batchInsert" => {
            let mut tx = db.begin_tx();
            for row in c["records"].as_array().ok_or_else(|| invalid("缺少记录列表"))? {
                let components = search::vector(&row["vector"])?;
                if let Some(n) = row.get("id") {
                    tx.insert_with_id(id(n)?, &components, field(row, "payload")?)
                } else {
                    tx.insert(&components, field(row, "payload")?)
                }
            }
            json!(ids(tx.commit()?))
        }
        "updatePayload" => {
            db.update_payload(node()?, field(c, "payload")?)?;
            null
        }
        "patchPayload" => {
            db.patch_payload(node()?, field(c, "patch")?)?;
            null
        }
        "compareAndSetPayloadField" => {
            db.compare_and_set_payload_field(node()?, &field::<String>(c, "field")?, &field(c, "expected")?, field(c, "replacement")?)?;
            null
        }
        "updateVector" => {
            db.update_vector(node()?, &vec()?)?;
            null
        }
        "delete" => {
            db.delete(node()?)?;
            null
        }
        "deleteManyAtomic" => json!(db.delete_many_atomic(&id_list(&c["ids"])?)?),
        "validateDeleteSet" => {
            db.validate_delete_set(&id_list(&c["ids"])?.into_iter().collect())?;
            null
        }
        "get" => db.get(node()?)?.map(tql::node).transpose()?.unwrap_or(null),
        "getPayload" => json!(db.get_payload(node()?)?),
        "contains" => json!(db.contains(node()?)?),
        "dim" => json!(db.dim()),
        "nodeCount" => json!(db.node_count()?),
        "allNodeIds" => json!(ids(db.all_node_ids()?)),
        "link" => {
            db.link(src()?, dst()?, &label()?, field(c, "weight")?)?;
            null
        }
        "unlink" => {
            if let Some(label) = opt::<String>(c, "label")? {
                db.unlink_label(src()?, dst()?, &label)?
            } else {
                db.unlink(src()?, dst()?)?
            }
            null
        }
        "upsertEdge" => {
            db.upsert_edge(src()?, dst()?, &label()?, field(c, "weight")?, c["metadata"].clone())?;
            null
        }
        "updateEdge" => {
            db.update_edge(src()?, dst()?, &label()?, opt(c, "weight")?, c.get("metadata").cloned())?;
            null
        }
        "edgePage" => {
            let direction = match c["direction"].as_str() {
                Some("incoming") => ReachabilityDirection::Incoming,
                Some("outgoing") => ReachabilityDirection::Outgoing,
                Some("both") => ReachabilityDirection::Both,
                _ => return Err(invalid("无效的边方向")),
            };
            let (edges, total) = db.edge_page(node()?, direction, opt::<String>(c, "label")?.as_deref(), field(c, "offset")?, field(c, "limit")?)?;
            json!({"total":total,"edges":edges.into_iter().map(|e|json!({"source":e.source_id.to_string(),"target":e.target_id.to_string(),"label":e.label,"weight":e.weight,"metadata":e.metadata})).collect::<Vec<_>>()})
        }
        "getEdge" => db
            .get_edge(src()?, dst()?, &label()?)?
            .map(|e| json!({"target":e.target_id.to_string(),"label":e.label,"weight":e.weight,"metadata":e.metadata}))
            .unwrap_or(null),
        "getEdges" => json!(db
            .get_edges(node()?)?
            .into_iter()
            .map(|e| json!({"target":e.target_id.to_string(),"label":e.label,"weight":e.weight,"metadata":e.metadata}))
            .collect::<Vec<_>>()),
        "getIncomingEdges" => json!(db
            .get_incoming_edges(node()?, opt::<String>(c, "label")?.as_deref())?
            .into_iter()
            .map(|e| json!({"source":e.source_id.to_string(),"target":e.target_id.to_string(),"label":e.label,"weight":e.weight,"metadata":e.metadata}))
            .collect::<Vec<_>>()),
        "neighbors" => json!(ids(db.neighbors_with_labels(node()?, field(c, "depth")?, opt::<Vec<String>>(c, "labels")?.as_deref())?)),
        "reachable" | "reachableDetailed" => {
            let mut v = reach_result(db.reachable_detailed(node()?, &reach_config(c)?)?);
            if op == "reachable" {
                v["results"].take()
            } else {
                v
            }
        }
        "querySubgraph" => {
            let graph = db.query_subgraph(node()?, &reach_config(c)?)?;
            let nodes = graph.nodes.into_iter().map(|n| json!({"id":n.id.to_string(),"payload":n.payload})).collect::<Vec<_>>();
            let edges = graph
                .edges
                .into_iter()
                .map(|e| {
                    json!({
                        "source":e.source_id.to_string(), "target":e.target_id.to_string(),
                        "label":e.label, "weight":e.weight, "metadata":e.metadata,
                    })
                })
                .collect::<Vec<_>>();
            json!({"nodes":nodes,"edges":edges,"visitedNodes":graph.visited_nodes,"traversedEdges":graph.traversed_edges,"truncated":graph.truncated})
        }
        "shortestPath" => json!(db.shortest_path(src()?, dst()?, field(c, "maxDepth")?, opt::<String>(c, "label")?.as_deref())?.map(ids)),
        "shortestPathBidirectional" => {
            let config = reach_config(c)?;
            let budget = triviumdb::graph::budget::TraversalBudget {
                max_depth: config.max_depth,
                max_frontier_size: config.max_frontier_size,
                max_visited_nodes: config.max_visited_nodes,
                max_examined_edges: config.max_edges,
                exhaustion_policy: config.exhaustion_policy,
            };
            let result = db.shortest_path_bidirectional(src()?, dst()?, opt::<String>(c, "label")?.as_deref(), &budget)?;
            json!({"path":result.path.map(ids),"metrics":result.metrics,"truncated":result.truncated,"bidirectional":result.bidirectional})
        }
        "shortestPathDetailed" => reach_result(db.shortest_path_detailed(src()?, dst()?, field(c, "maxDepth")?, opt(c, "label")?)?),
        "leidenCluster" => {
            let l = db.leiden_cluster(field(c, "minCommunitySize")?, opt(c, "maxIterations")?, opt(c, "withCentroids")?)?;
            json!({"nodeToCluster":l.node_to_cluster,"clusterSizes":l.cluster_sizes,"centroids":l.centroids,"numClusters":l.num_clusters})
        }
        "graphStats" => json!(db.graph_stats()?),
        "validateGraph" => json!(db.validate_graph()?),
        "repairGraphIndexes" => json!(db.repair_graph_indexes()?),
        "indexText" => {
            db.index_text(node()?, &text()?)?;
            null
        }
        "indexKeyword" => {
            db.index_keyword(node()?, &field::<String>(c, "keyword")?)?;
            null
        }
        "buildTextIndex" => {
            db.build_text_index()?;
            null
        }
        "rebuildTextIndex" => {
            let documents = c["documents"]
                .as_array()
                .ok_or_else(|| invalid("缺少文档列表"))?
                .iter()
                .map(|d| {
                    Ok(TextIndexDocument {
                        id: id(&d["id"])?,
                        text: field(d, "text")?,
                        keywords: opt(d, "keywords")?.unwrap_or_default(),
                    })
                })
                .collect::<Result<Vec<_>>>()?;
            db.rebuild_text_index(&documents)?;
            null
        }
        "indexedLookup" => {
            let eq = field::<serde_json::Map<String, Value>>(c, "equalities")?.into_iter().collect::<Vec<_>>();
            json!(ids(db.indexed_lookup(&eq, field(c, "maxResults")?)?))
        }
        "substringLookup" => json!(ids(db.substring_lookup(
            &field::<String>(c, "field")?,
            &field::<String>(c, "needle")?,
            field(c, "maxResults")?
        )?)),
        "listUniqueIndexes" => json!(db.list_unique_indexes()?),
        "indexInfo" => json!(db.index_info()?),
        "flush" => {
            db.flush()?;
            null
        }
        "compact" => {
            db.compact()?;
            null
        }
        "enableAutoCompaction" => {
            db.enable_auto_compaction(Duration::from_secs(field(c, "intervalSecs")?))?;
            null
        }
        "disableAutoCompaction" => {
            db.disable_auto_compaction();
            null
        }
        "setAutoBuildQuiver" => {
            db.set_auto_build_quiver(field(c, "enabled")?)?;
            null
        }
        "setSyncMode" => {
            db.set_sync_mode(match c["mode"].as_str() {
                Some("full") => SyncMode::Full,
                Some("normal") => SyncMode::Normal,
                Some("off") => SyncMode::Off,
                _ => return Err(invalid("同步模式无效")),
            })?;
            null
        }
        "setMemoryLimit" => {
            db.set_memory_limit(budget::memory(field(c, "bytes")?))?;
            null
        }
        "reserveNodes" => {
            db.reserve_nodes(field(c, "additional")?)?;
            null
        }
        "clearSearchState" => {
            db.clear_search_state()?;
            null
        }
        "buildQuiver" => {
            let mut config = triviumdb::index::quiver::QuIVerConfig::default();
            if let Some(m) = opt(c, "m")? {
                config.m = m;
            }
            if let Some(ef) = opt(c, "efConstruction")? {
                config.ef_construction = ef;
            }
            if let Some(alpha) = opt(c, "alpha")? {
                config.alpha = alpha;
            }
            db.build_quiver_index(Some(config))?;
            null
        }
        "walStats" => {
            let w = db.wal_stats();
            json!({"writtenBytes":w.written_bytes.to_string(),"logicalBytes":w.logical_bytes.to_string(),"syncCount":w.sync_count.to_string()})
        }
        "quiverStatus" => {
            json!({"persisted":db.has_persisted_quiver()?,"correctedSm":db.quiver_corrected_sm_enabled(),"smL2":db.quiver_sm_l2_enabled(),"smNativeL2":db.quiver_sm_native_l2_enabled()})
        }
        "enableQuiverSmL2" => {
            db.enable_quiver_sm_l2()?;
            null
        }
        "enableQuiverSmNativeL2" => {
            db.enable_quiver_sm_native_l2()?;
            null
        }
        "enableQuiverCorrectedSm" => {
            let items = field::<Vec<(Value, f32)>>(c, "coefficients")?
                .into_iter()
                .map(|(n, v)| Ok((id(&n)?, v)))
                .collect::<Result<Vec<_>>>()?;
            db.enable_quiver_corrected_sm(&items)?;
            null
        }
        "storageInfo" => json!(db.storage_info()),
        "resourceStats" => json!(db.resource_stats()),
        "instanceStats" => json!(db.instance_stats()),
        "estimatedMemory" => json!(db.estimated_memory()),
        "indexMemoryStats" => json!(db.index_memory_stats()),
        "payloadMemoryStats" => json!(db.payload_memory_stats()),
        "storageWriteStats" => json!(db.storage_write_stats()),
        "publishGenerationManifest" => json!(db.publish_generation_manifest(&field::<String>(c, "generationId")?)?),
        "shutdownStatus" => json!(db.shutdown_status()),
        "requestShutdown" => json!(db.request_shutdown()?),
        "closeTimeout" => json!(db.close_timeout(Duration::from_millis(field(c, "timeoutMs")?))?),
        "close" => {
            db.close()?;
            null
        }
        name if search::OPERATIONS.contains(&name) => search::execute(db, name, c)?,
        _ => return Err(invalid(format!("未知的数据库操作 {op}"))),
    };
    Ok(result)
}
