import { readFileSync, writeFileSync, readdirSync, existsSync, mkdirSync } from 'fs';
import { join } from 'path';

interface TrackPoint {
  lat: number;
  lon: number;
  ele?: number;
}

// 计算两个点之间的距离（haversine 公式）
function calculateDistance(point1: TrackPoint, point2: TrackPoint): number {
  const R = 6371000; // 地球半径，单位米
  const lat1Rad = (point1.lat * Math.PI) / 180;
  const lat2Rad = (point2.lat * Math.PI) / 180;
  const deltaLatRad = ((point2.lat - point1.lat) * Math.PI) / 180;
  const deltaLonRad = ((point2.lon - point1.lon) * Math.PI) / 180;

  const a = Math.sin(deltaLatRad / 2) * Math.sin(deltaLatRad / 2) +
    Math.cos(lat1Rad) * Math.cos(lat2Rad) *
    Math.sin(deltaLonRad / 2) * Math.sin(deltaLonRad / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

  return R * c;
}

// 解析GPX文件中的轨迹点
function parseGpxTrackPoints(gpxContent: string): TrackPoint[] {
  const points: TrackPoint[] = [];
  const trkptRegex = /<trkpt[^>]*lat="([^"]*)"[^>]*lon="([^"]*)"[^>]*>/g;
  const eleRegex = /<ele>([^<]*)<\/ele>/g;

  let match;
  const trkptMatches: { lat: string; lon: string; fullMatch: string }[] = [];
  
  while ((match = trkptRegex.exec(gpxContent)) !== null) {
    trkptMatches.push({
      lat: match[1],
      lon: match[2],
      fullMatch: match[0]
    });
  }

  // 为每个轨迹点查找对应的海拔
  for (const trkptMatch of trkptMatches) {
    const point: TrackPoint = {
      lat: parseFloat(trkptMatch.lat),
      lon: parseFloat(trkptMatch.lon)
    };

    // 查找该点后面的海拔信息
    const trkptIndex = gpxContent.indexOf(trkptMatch.fullMatch);
    const nextTrkptIndex = gpxContent.indexOf('<trkpt', trkptIndex + 1);
    const searchEnd = nextTrkptIndex === -1 ? gpxContent.length : nextTrkptIndex;
    const segment = gpxContent.substring(trkptIndex, searchEnd);
    
    const eleMatch = eleRegex.exec(segment);
    if (eleMatch) {
      point.ele = parseFloat(eleMatch[1]);
    }
    
    // 重置正则表达式
    eleRegex.lastIndex = 0;
    
    points.push(point);
  }

  return points;
}

// 对轨迹进行插点处理
function interpolateTrack(trackPoints: TrackPoint[]): TrackPoint[] {
  if (trackPoints.length < 2) {
    return trackPoints;
  }

  const result: TrackPoint[] = [trackPoints[0]];
  
  for (let i = 1; i < trackPoints.length; i++) {
    const prevPoint = result[result.length - 1];
    const currentPoint = trackPoints[i];
    const distance = calculateDistance(prevPoint, currentPoint);
    
    // 如果距离超过1km，需要插点
    if (distance > 1000) {
      const numSegments = Math.ceil(distance / 1000);
      
      for (let j = 1; j < numSegments; j++) {
        const ratio = j / numSegments;
        const interpolatedPoint: TrackPoint = {
          lat: prevPoint.lat + (currentPoint.lat - prevPoint.lat) * ratio,
          lon: prevPoint.lon + (currentPoint.lon - prevPoint.lon) * ratio,
          ele: prevPoint.ele && currentPoint.ele 
            ? prevPoint.ele + (currentPoint.ele - prevPoint.ele) * ratio
            : (prevPoint.ele || currentPoint.ele)
        };
        result.push(interpolatedPoint);
      }
    }
    
    result.push(currentPoint);
  }
  
  return result;
}

// 生成GPX文件内容
function generateGpxContent(originalContent: string, newPoints: TrackPoint[]): string {
  // 提取原始GPX的头部信息
  const headerMatch = originalContent.match(/<gpx[^>]*>[\s\S]*?<trkseg>/);
  const footerMatch = originalContent.match(/<\/trkseg>[\s\S]*?<\/gpx>/);
  
  if (!headerMatch || !footerMatch) {
    throw new Error('无法解析GPX文件结构');
  }

  let gpxContent = headerMatch[0];
  
  // 添加新的轨迹点
  for (const point of newPoints) {
    gpxContent += `\n      <trkpt lat="${point.lat}" lon="${point.lon}">`;
    if (point.ele !== undefined) {
      gpxContent += `\n        <ele>${point.ele}</ele>`;
    }
    gpxContent += `\n      </trkpt>`;
  }
  
  gpxContent += '\n    ' + footerMatch[0];
  
  return gpxContent;
}

// 处理单个GPX文件
function processGpxFile(inputPath: string, outputPath: string): {
  originalPoints: number;
  newPoints: number;
  maxDistanceBefore: number;
  maxDistanceAfter: number;
} {
  const gpxContent = readFileSync(inputPath, 'utf-8');
  const trackPoints = parseGpxTrackPoints(gpxContent);
  
  if (trackPoints.length === 0) {
    throw new Error(`没有找到轨迹数据: ${inputPath}`);
  }
  
  const originalPoints = trackPoints.length;
  let maxDistanceBefore = 0;
  
  // 计算处理前的最大距离
  for (let i = 1; i < trackPoints.length; i++) {
    const distance = calculateDistance(trackPoints[i - 1], trackPoints[i]);
    maxDistanceBefore = Math.max(maxDistanceBefore, distance);
  }
  
  // 插点处理
  const interpolatedPoints = interpolateTrack(trackPoints);
  const newPoints = interpolatedPoints.length;
  
  // 计算处理后的最大距离
  let maxDistanceAfter = 0;
  for (let i = 1; i < interpolatedPoints.length; i++) {
    const distance = calculateDistance(interpolatedPoints[i - 1], interpolatedPoints[i]);
    maxDistanceAfter = Math.max(maxDistanceAfter, distance);
  }
  
  // 生成新的GPX内容
  const newGpxContent = generateGpxContent(gpxContent, interpolatedPoints);
  writeFileSync(outputPath, newGpxContent, 'utf-8');
  
  return { originalPoints, newPoints, maxDistanceBefore, maxDistanceAfter };
}

// 主处理函数
function main() {
  const beforeDir = './before';
  const afterDir = './after';
  
  if (!existsSync(beforeDir)) {
    console.error('before 文件夹不存在');
    process.exit(1);
  }
  
  if (!existsSync(afterDir)) {
    mkdirSync(afterDir, { recursive: true });
  }
  
  const files = readdirSync(beforeDir).filter(file => file.endsWith('.gpx'));
  
  if (files.length === 0) {
    console.log('在 before 文件夹中没有找到 GPX 文件');
    return;
  }
  
  console.log(`找到 ${files.length} 个 GPX 文件，开始处理...\n`);
  
  let totalOriginalPoints = 0;
  let totalNewPoints = 0;
  let globalMaxDistanceBefore = 0;
  let globalMaxDistanceAfter = 0;
  
  for (const file of files) {
    try {
      const inputPath = join(beforeDir, file);
      const outputPath = join(afterDir, file);
      
      const result = processGpxFile(inputPath, outputPath);
      const change = result.newPoints - result.originalPoints;
      
      console.log(`${file}:`);
      console.log(`  原始点数: ${result.originalPoints}`);
      console.log(`  处理后点数: ${result.newPoints}`);
      console.log(`  变化量: +${change}`);
      console.log(`  处理前最大点距离: ${(result.maxDistanceBefore / 1000).toFixed(2)}km`);
      console.log(`  处理后最大点距离: ${(result.maxDistanceAfter / 1000).toFixed(2)}km`);
      console.log('');
      
      totalOriginalPoints += result.originalPoints;
      totalNewPoints += result.newPoints;
      globalMaxDistanceBefore = Math.max(globalMaxDistanceBefore, result.maxDistanceBefore);
      globalMaxDistanceAfter = Math.max(globalMaxDistanceAfter, result.maxDistanceAfter);
      
    } catch (error) {
      console.error(`处理文件 ${file} 时出错:`, error);
    }
  }
  
  console.log('=== 总计 ===');
  console.log(`处理文件数: ${files.length}`);
  console.log(`总原始点数: ${totalOriginalPoints}`);
  console.log(`总处理后点数: ${totalNewPoints}`);
  console.log(`总变化量: +${totalNewPoints - totalOriginalPoints}`);
  console.log(`全局处理前最大点距离: ${(globalMaxDistanceBefore / 1000).toFixed(2)}km`);
  console.log(`全局处理后最大点距离: ${(globalMaxDistanceAfter / 1000).toFixed(2)}km`);
}

if (import.meta.main) {
  main();
}