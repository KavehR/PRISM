<?php

$sourceFilePath = 'UU-P07_lon_lat_depth_dTemp';
$targetFilePath = '../three.js/three.js-master/examples/sat_aegean.json';

$x_size = 720;
$y_size = 360;
$z_size = 29;

$data = "[";

// Set the stride value (process every nth line)
$stride = 1; // Adjust this value as needed


// Open the source file for reading
$sourceFile = fopen($sourceFilePath, 'r');

if (!$sourceFile) {
    die("Unable to open source file.");
}

// Open the target file for writing
$targetFile = fopen($targetFilePath, 'w');

if (!$targetFile) {
    fclose($sourceFile);
    die("Unable to open target file.");
}

$uniqueValues0 = [];
$uniqueValues1 = [];
$uniqueValues2 = [];
$counter = 0;

$dataArray = array();

// Process the source file line by line with the specified stride
$lineNumber = 0;
while (($line = fgets($sourceFile)) !== false) {
    $lineNumber++;

    if ($lineNumber % $stride !== 0) {
        continue;
    }

    $output = preg_replace('!\s+!', ',', $line);
    $output = trim($output,",");

    $matches = explode(",",$output);

    $targetLine ="";


    // Use preg_match to extract values using the provided regex
    if (count($matches) == 4) {


        if($matches[0] < 19.75 || $matches[0] > 31.75 || $matches[1] < 34.75 || $matches[1] > 41.25)
        {
            continue;
        }

        if($matches[3] < -400 || $matches[3] > 400)
        {
            if($counter > 1)
            {
                if($matches[3] < -400)
                    $targetLine .= " 0.0";
                else if($matches[3] > 400)
                    $targetLine .= " 1.0";
            }
            

            $data .= $targetLine;

            if($matches[3] < -400)
                array_push($dataArray, "0.0");
            else if($matches[3] > 400)
                array_push($dataArray, "1.0");

            //array_push($dataArray, "?");

            continue;
        }

        echo $matches[3]."<br>";

        $normalizedTemperature = normalize($matches[3], -400, 400);

        array_push($dataArray, $normalizedTemperature);

        $counter++;

        // Count unique values for $values[0]
        $uniqueValues0[$matches[0]] = true;

        // Count unique values for $values[1]
        $uniqueValues1[$matches[1]] = true;

        // Count unique values for $values[2]
        $uniqueValues2[$matches[2]] = true;

        if($counter > 1)
            $targetLine .= ",";
        
        $targetLine .= $normalizedTemperature;

        $data .= $targetLine;


    } else {
        // Handle lines that do not match the expected format
        echo "Invalid line format: ".$line."<br />";
    }
}

// Count the number of unique values
$countValues0 = count($uniqueValues0);
$countValues1 = count($uniqueValues1);
$countValues2 = count($uniqueValues2);

echo "Number of unique values for values[0]: $countValues0<br>";
echo "Number of unique values for values[1]: $countValues1<br>";
echo "Number of unique values for values[2]: $countValues2<br>";

$data .= "]";
/*
echo "<pre>";
print_r($dataArray);
echo "</pre>";
*/

$final = $dataArray;

// Example usage
$sizeX = $countValues0;
$sizeY = $countValues1;
$sizeZ = $countValues2;

// Replace this with your actual temperature data array
$temperatureDataArray = $dataArray;

ob_implicit_flush(1);


$TLI = false;


$jsonString ="";

if(!$TLI)
    $jsonString = json_encode($dataArray);
else{
    $resultArray = trilinearInterpolation($sizeX, $sizeY, $sizeZ, $temperatureDataArray);
    $jsonString = json_encode($resultArray);
}
 

fwrite($targetFile, str_replace('"', '',$jsonString));

// Close the source and target files
fclose($sourceFile);

// Move the file pointer back by one character to overwrite the trailing comma
fseek($targetFile, -1, SEEK_END);

// Close the target file
fclose($targetFile);

echo "Conversion completed.<br />".$counter;

echo "<pre>";
foreach(array_keys($uniqueValues2) as $paramName)
  echo $paramName . " Km<br><br>";
echo "</pre>";



/**
 * Normalize a value based on the given min-max range.
 *
 * @param float $value
 * @param float $min
 * @param float $max
 * @return float
 */
function normalize($value, $min, $max, $precision = 5) {
    $normalized = ($value - $min) / ($max - $min);
    return number_format($normalized, $precision, '.', '');
}

function trilinearInterpolation($sizeX, $sizeY, $sizeZ, $temperatureDataArray) {
    $resultArray = [];

    // Calculate the total number of positions
    $totalPositions = $sizeX * $sizeY * $sizeZ;
    $processedPositions = 0;

    // Loop through each position in the volume
    for ($z = 0; $z < $sizeZ; $z++) {
        for ($y = 0; $y < $sizeY; $y++) {
            for ($x = 0; $x < $sizeX; $x++) {
                $currentIndex = $z * ($sizeX * $sizeY) + $y * $sizeX + $x;
                $currentValue = $temperatureDataArray[$currentIndex];

                // Skip already known values
                if ($currentValue !== "?") {
                    $resultArray[$currentIndex] = $currentValue;
                    continue;
                }

                // Perform trilinear interpolation for unknown values
                $surroundingValues = getSurroundingValues($x, $y, $z, $sizeX, $sizeY, $sizeZ, $temperatureDataArray);

                // Calculate the interpolated value
                $interpolatedValue = calculateInterpolation($x, $y, $z, $sizeX, $sizeY, $sizeZ, $surroundingValues);

                $resultArray[$currentIndex] = $interpolatedValue;

                 // Increment the processed positions count
                 $processedPositions++;

                 // Flush and update the display every 1000 positions
                 if ($processedPositions % 1000 === 0) {
                     echo "Processed ".$processedPositions." positions out of ".$totalPositions."<br>";
                     flush();
                 }
            }
        }
    }

    return $resultArray;
}

function getSurroundingValues($x, $y, $z, $sizeX, $sizeY, $sizeZ, $temperatureDataArray) {
    $surroundingValues = [];

    for ($dz = -1; $dz <= 1; $dz++) {
        for ($dy = -1; $dy <= 1; $dy++) {
            for ($dx = -1; $dx <= 1; $dx++) {
                $newX = ($x + $dx + $sizeX) % $sizeX; // Handle looping at borders
                $newY = ($y + $dy + $sizeY) % $sizeY;
                $newZ = ($z + $dz + $sizeZ) % $sizeZ;

                $index = $newZ * ($sizeX * $sizeY) + $newY * $sizeX + $newX;
                $value = $temperatureDataArray[$index];

                $surroundingValues[] = $value;
            }
        }
    }

    return $surroundingValues;
}

function calculateInterpolation($x, $y, $z, $sizeX, $sizeY, $sizeZ, $surroundingValues) {
    $sum = 0;
    $count = 0;

    // Calculate the sum of surrounding values
    foreach ($surroundingValues as $value) {
        if ($value !== "?") {
            $sum += $value;
            $count++;
        }
    }

    // If there are valid surrounding values, calculate the average
    if ($count > 0) {
        $average = $sum / $count;
         // Round the result to 5 digits
        return number_format($average, 5, '.', '');
        //return $sum / $count;
    }

    // If no valid surrounding values, return a default value (e.g., 0.5)
    return 0.5;
}



// Now $resultArray contains the interpolated values
?>


